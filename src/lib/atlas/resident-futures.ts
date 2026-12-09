import { ResidentDag, type ResidentEvent, type ResidentRoot } from "./resident-dag.mjs";
import {
  KernelSelector,
  assertKernelParity,
  comparableKernelWork,
  type KernelRoute,
  type KernelSelection,
} from "./kernel-selection.ts";
import { atlasPin } from "./pin.ts";
import { residentPin } from "./resident-pin.ts";
import { componentPin } from "./component-pin.ts";
import { createWasmSim } from "../../../vendor/omnigenesis/runtime/sim/wasm.js";
import type { AtlasAssets, AtlasWorld } from "./assets.ts";

export type FutureSource = Pick<
  AtlasAssets,
  "world" | "worldText" | "gridBytes" | "residentBytes"
> & { componentBytes?: ArrayBuffer };
export type ResidentForecast = {
  rootTick: number;
  rootHash: string;
  agent: number;
  destination: string;
  alternatives: {
    label: string;
    tick: number;
    hash: string;
    distance: number;
    arrivedEvent: boolean;
  }[];
  freshTicks: number;
  reusedTicks: number;
  stateJoins: number;
  rootReused: boolean;
  verificationFreshTicks: number;
  verificationReusedTicks: number;
  predictionEngine: KernelRoute;
  kernelSelection?: KernelSelection;
  pairedTiming?: { originalMs: number; componentMs: number; comparable: boolean };
  pathsFresh: number;
  pathsReused: number;
};

/** Read-only counterfactuals on two privately owned source runtimes.
 * No result can be used as approval or imported into the live authority.
 */
export async function createResidentForecastSession(
  assets: FutureSource,
  options: { adaptive?: boolean } = {},
) {
  if (!residentPin || !assets.residentBytes) throw Error("Resident forecast unavailable");
  const source = {
    wasm: new Uint8Array(assets.residentBytes.slice(0)),
    grid: new Uint8Array(assets.gridBytes.slice(0)),
    worldText: assets.worldText,
    seed: assets.world.seed,
    expected: {
      wasm: residentPin.sha256,
      grid: atlasPin.gridSha256,
      world: atlasPin.worldManifestSha256,
    },
  };
  const world = JSON.parse(source.worldText) as AtlasWorld;
  // Candidate may only forecast; the verifier and terminal reader are
  // always the original source. Both source pins must be present.
  if (
    assets.componentBytes &&
    (residentPin.sha256 !== componentPin.parentSha256 ||
      assets.componentBytes.byteLength !== componentPin.bytes)
  )
    throw Error("Component source binding");
  const candidate = assets.componentBytes
    ? {
        ...source,
        wasm: new Uint8Array(assets.componentBytes.slice(0)),
        expected: { ...source.expected, wasm: componentPin.sha256 },
        componentMode: 4 as const,
      }
    : source;
  const adaptive = options.adaptive === true;
  const selector = adaptive && assets.componentBytes ? new KernelSelector() : null;
  const nodes = selector ? 512 : 1024,
    bytes = selector ? 32 * 1024 * 1024 : 64 * 1024 * 1024;
  let dag = await ResidentDag.create(candidate, nodes, bytes, "state");
  let shadow = selector ? await ResidentDag.create(source, nodes, bytes, "state") : null;
  let predictionEngine: KernelRoute = assets.componentBytes ? "component-path" : "original";
  let failed = false;
  const verifier = await ResidentDag.createVerifier(source);
  const reader = await createWasmSim(
    { world, worldText: source.worldText, gridBytes: source.grid.slice().buffer },
    { verifiedBytes: source.wasm.slice().buffer, seed: source.seed },
  );
  return function forecast(
    root: ResidentRoot,
    agent: number,
    destination: { id: string; pos: readonly number[] },
  ): ResidentForecast {
    if (failed) throw Error("Kernel forecast session faulted");
    if (
      !Number.isSafeInteger(agent) ||
      agent < 1 ||
      agent > 1_000_000 ||
      destination.pos.length !== 3 ||
      !destination.pos.every(Number.isFinite) ||
      root.tick + 480 > 36000
    )
      throw Error("Resident forecast unavailable");
    const rootCopy = { ...root, bytes: root.bytes.slice() };
    const target = { id: destination.id, pos: [...destination.pos] };
    const poi = world.pois.find((p) => p.id.toLowerCase().replaceAll("_", "-") === target.id);
    if (!poi || !poi.pos.every((v, i) => v === target.pos[i]))
      throw Error("Forecast destination binding");
    if (
      !reader.restore(rootCopy.bytes.slice()) ||
      reader.hash() !== rootCopy.hash ||
      reader.tickCount() !== rootCopy.tick ||
      !reader
        .snapshot()
        .agents.some((v: { id: number; kind: string }) => v.id === agent && v.kind === "villager")
    )
      throw Error("Forecast root or resident refused");
    const tick: ResidentEvent = { kind: "ticks", count: 120 };
    const call: ResidentEvent = { kind: "call", agent, x: target.pos[0], z: target.pos[2] };
    const branches: ResidentEvent[][] = [
      [tick, tick, tick, tick],
      [call, tick, tick, tick, tick],
      [tick, call, tick, tick, tick],
      [tick, tick, call, tick, tick],
    ];
    const labels = ["No dispatch", "Dispatch now", "Dispatch after 4 s", "Dispatch after 8 s"];
    // The pair is measured against the same captured bytes and events, with
    // alternating execution order. Never use a shadow result until exact
    // parity and original-source verification have both succeeded.
    const route = predictionEngine;
    const execute = (graph: ResidentDag) => {
      const before = graph.componentStats,
        start = performance.now();
      const evaluated = graph.evaluate(rootCopy, branches),
        elapsed = performance.now() - start;
      const after = graph.componentStats;
      return {
        ...evaluated,
        elapsed,
        pathsFresh: after.pathsFresh - before.pathsFresh,
        pathsReused: after.pathsReused - before.pathsReused,
      };
    };
    let optimized: ReturnType<typeof execute>;
    let proof: ReturnType<typeof verifier.verify>;
    let pairedTiming: ResidentForecast["pairedTiming"];
    try {
      if (shadow && selector) {
        const reversed = selector.selection.probes % 2 === 1;
        const first = execute(reversed ? shadow : dag),
          second = execute(reversed ? dag : shadow);
        const component = reversed ? second : first,
          original = reversed ? first : second;
        assertKernelParity(component.results, original.results);
        proof = verifier.verify(rootCopy, branches, component.results);
        optimized = component;
        pairedTiming = {
          originalMs: original.elapsed,
          componentMs: component.elapsed,
          comparable: comparableKernelWork(original.work, component.work),
        };
        const choice = selector.observe(
          pairedTiming.originalMs,
          pairedTiming.componentMs,
          pairedTiming.comparable,
        );
        if (choice.status !== "calibrating") {
          if (choice.next === "original") {
            dag = shadow;
            predictionEngine = "original";
          }
          shadow = null;
          dag.finishCalibration();
        }
      } else {
        optimized = execute(dag);
        proof = verifier.verify(rootCopy, branches, optimized.results);
      }
    } catch (error) {
      failed = true;
      throw error;
    }
    const alternatives = optimized.results.map((r, i) => {
      if (!r.completed) throw Error("Forecast command refused");
      const last = r.trace.at(-1)!;
      if (
        !reader.restore(last.bytes) ||
        reader.hash() !== last.receipt.hash ||
        reader.tickCount() !== rootCopy.tick + 480
      )
        throw Error("Forecast terminal mismatch");
      const a = reader.snapshot().agents.find((v: { id: number }) => v.id === agent);
      if (!a || a.kind !== "villager" || !a.pos.every(Number.isFinite))
        throw Error("Forecast resident unavailable");
      return {
        label: labels[i],
        tick: last.receipt.tick,
        hash: last.receipt.hash,
        distance: Math.hypot(a.pos[0] - target.pos[0], a.pos[2] - target.pos[2]),
        arrivedEvent:
          i !== 0 &&
          Boolean(
            a.log?.some(
              ([t, kind, detail]: [number, string, string]) =>
                t >= rootCopy.tick + (i - 1) * 120 && kind === "arrived" && detail === "call",
            ),
          ),
      };
    });
    return {
      rootTick: rootCopy.tick,
      rootHash: rootCopy.hash,
      agent,
      destination: target.id,
      alternatives,
      freshTicks: optimized.work.ticks,
      reusedTicks: optimized.work.reusedTicks,
      stateJoins: optimized.work.stateJoins,
      rootReused: optimized.work.rootReused,
      verificationFreshTicks: proof.freshTicks,
      verificationReusedTicks: proof.reusedTicks,
      predictionEngine: route,
      ...(pairedTiming ? { pairedTiming } : {}),
      ...(adaptive
        ? {
            kernelSelection: selector?.selection ?? {
              status: "single-route" as const,
              next: route,
              samples: 0,
              probes: 0,
            },
          }
        : {}),
      pathsFresh: optimized.pathsFresh,
      pathsReused: optimized.pathsReused,
    };
  };
}
export async function forecastResident(
  assets: FutureSource,
  root: ResidentRoot,
  agent: number,
  destination: { id: string; pos: readonly number[] },
): Promise<ResidentForecast> {
  const forecast = await createResidentForecastSession(assets);
  return forecast(root, agent, destination);
}
