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

/** Bind the two immutable source modules once per forecast worker. No
 * mutable simulation, proof records or live command authority are shared. */
export async function prepareResidentExecution(assets: FutureSource) {
  if (!residentPin || !assets.residentBytes) throw Error("Resident forecast unavailable");
  if (
    !(assets.residentBytes instanceof ArrayBuffer) ||
    assets.residentBytes.byteLength !== residentPin.bytes ||
    !(assets.gridBytes instanceof ArrayBuffer) ||
    assets.gridBytes.byteLength < 1 ||
    assets.gridBytes.byteLength > 32 * 1024 * 1024 ||
    typeof assets.worldText !== "string" ||
    assets.worldText.length > 300000
  )
    throw Error("Forecast asset size");
  const hasComponent = assets.componentBytes !== undefined;
  if (
    hasComponent &&
    (!(assets.componentBytes instanceof ArrayBuffer) ||
      assets.componentBytes.byteLength !== componentPin.bytes ||
      residentPin.sha256 !== componentPin.parentSha256)
  )
    throw Error("Component source binding");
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
  const candidateSource = hasComponent
    ? {
        ...source,
        wasm: new Uint8Array(assets.componentBytes!.slice(0)),
        expected: { ...source.expected, wasm: componentPin.sha256 },
        componentMode: 4 as const,
      }
    : null;
  try {
    const [original, candidate] = await Promise.all([
      ResidentDag.prepare(source),
      candidateSource ? ResidentDag.prepare(candidateSource) : null,
    ]);
    return Object.freeze({
      original,
      candidate: candidate ?? original,
      worldText: source.worldText,
      hasComponent,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "source binding")
      throw Error("Forecast asset binding: source binding");
    throw error;
  }
}
export type PreparedResidentExecution = Awaited<ReturnType<typeof prepareResidentExecution>>;
/** Read-only counterfactuals on privately owned source runtimes. */
export async function createResidentForecastSession(
  assets: FutureSource,
  options: { adaptive?: boolean } = {},
) {
  return createPreparedResidentForecastSession(await prepareResidentExecution(assets), options);
}
export async function createPreparedResidentForecastSession(
  prepared: PreparedResidentExecution,
  options: { adaptive?: boolean } = {},
) {
  const world = JSON.parse(prepared.worldText) as AtlasWorld;
  const adaptive = options.adaptive === true;
  const selector = adaptive && prepared.hasComponent ? new KernelSelector() : null;
  const nodes = selector ? 512 : 1024,
    bytes = selector ? 32 * 1024 * 1024 : 64 * 1024 * 1024;
  let dag = await prepared.candidate.create(nodes, bytes, "state");
  let shadow = selector ? await prepared.original.create(nodes, bytes, "state") : null;
  let predictionEngine: KernelRoute = prepared.hasComponent ? "component-path" : "original";
  let failed = false;
  const verifier = await prepared.original.createVerifier();
  const reader = await prepared.original.instantiate();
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
