import { AtlasFlight, type MissionPreview, type MissionReceipt } from "./authority.ts";
import { ResidentTimeline, type ResidentJournal, type GroundTask } from "./timeline.ts";
import { atlasPin } from "./pin.ts";
import { residentPin } from "./resident-pin.ts";
import { componentPin } from "./component-pin.ts";
import { equalStateBytes, type ResidentRoot } from "./resident-dag.mjs";
import { prepareVerifiedWasmSim } from "../../../vendor/omnigenesis/runtime/sim/wasm.js";
import type { AtlasWorld, Destination, Vec3 } from "./assets.ts";
import type { FutureSource } from "./resident-futures.ts";
import type { Assignment } from "./assignment.ts";

const HORIZON = 480;
const MAX_SAVE = 2 * 1024 * 1024;
type Plan = Pick<MissionPreview, "id" | "visits" | "start" | "end" | "ticks" | "arrivals">;
export type SurveyInput = {
  root: ResidentRoot;
  journal: ResidentJournal;
  flightHistory: string;
  plan: Plan;
  flightBytes: ArrayBuffer;
  pack: ArrayBuffer;
  delays?: number[];
};
export type SurveyAlternative = {
  delayTicks: number;
  dispatchTick: number;
  dispatchHash: string;
  endTick: number;
  endHash: string;
  assignments: { assignment: Assignment; task: GroundTask }[];
  arrived: number;
  total: number;
  exactBoundaries: number;
};
export type SurveyForecast = {
  planId: string;
  flightStart: string;
  flightEnd: string;
  flightTicks: number;
  rootTick: number;
  rootHash: string;
  dispatchTick: number;
  dispatchHash: string;
  endTick: number;
  endHash: string;
  horizon: number;
  assignments: { assignment: Assignment; task: GroundTask }[];
  alternatives: SurveyAlternative[];
  exactBoundaries: number;
  sharedResidentTicks: number;
  predictionEngine: "original" | "component-path";
};
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
async function pin(bytes: ArrayBuffer, expected: string, max: number) {
  if (!(bytes instanceof ArrayBuffer) || bytes.byteLength < 1 || bytes.byteLength > max)
    throw Error("Forecast asset size");
  const copy = bytes.slice(0);
  const sha = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", copy)), (x) =>
    x.toString(16).padStart(2, "0"),
  ).join("");
  if (sha !== expected) throw Error("Forecast asset binding");
  return copy;
}
/** Joint product preview. Recompile and execute the existing flight authority
 * privately, then run the same resident timeline / assignment / arrival rules
 * in original and candidate WASM. Never publish a simulated receipt as live.
 */
export async function forecastSurvey(
  assets: FutureSource,
  input: SurveyInput,
): Promise<SurveyForecast> {
  return (await createSurveyForecastSession(assets))(input);
}

/** Worker-scoped immutable source binding; each request still owns its
 * original/candidate flight and resident execution state. */
export async function createSurveyForecastSession(assets: FutureSource) {
  if (!residentPin || !assets.residentBytes) throw Error("Resident forecast unavailable");
  const worldText = assets.worldText;
  if (typeof worldText !== "string" || worldText.length > 300000)
    throw Error("Forecast world bound");
  const [residentBytes, gridBytes] = await Promise.all([
    pin(assets.residentBytes, residentPin.sha256, residentPin.bytes),
    pin(assets.gridBytes, atlasPin.gridSha256, 32 * 1024 * 1024),
    pin(new TextEncoder().encode(worldText).buffer, atlasPin.worldManifestSha256, 300000),
  ]);
  const world = JSON.parse(worldText) as AtlasWorld;
  if (world.seed !== assets.world.seed) throw Error("Forecast seed binding");
  let candidate = residentBytes;
  const mode = assets.componentBytes ? 4 : 0;
  if (assets.componentBytes) {
    if (residentPin.sha256 !== componentPin.parentSha256) throw Error("Forecast component parent");
    candidate = await pin(assets.componentBytes, componentPin.sha256, componentPin.bytes);
  }
  const destinations = atlasPin.destinations.map((d) => {
    const poi = world.pois.find((p) => p.id.toLowerCase().replaceAll("_", "-") === d.id);
    if (!poi) throw Error("Forecast destination binding");
    return { ...d, position: [...d.position] as Vec3, poi };
  }) as Destination[];
  const sourceFactory = await prepareVerifiedWasmSim(residentBytes);
  const candidateFactory = mode === 4 ? await prepareVerifiedWasmSim(candidate) : sourceFactory;
  const pkg = { world, worldText, gridBytes };
  const sourceInstance = () => sourceFactory(pkg, { seed: world.seed });
  const candidateInstance = () => candidateFactory(pkg, { seed: world.seed, componentMode: mode });
  let preparedFlight: {
    bytes: ArrayBuffer;
    pack: ArrayBuffer;
    instantiate: Awaited<ReturnType<typeof AtlasFlight.prepare>>;
  } | null = null;
  return async function run(input: SurveyInput): Promise<SurveyForecast> {
    const root = { ...input.root, bytes: input.root.bytes.slice() };
    const journal = structuredClone(input.journal),
      plan = structuredClone(input.plan);
    const history = input.flightHistory;
    if (
      input.delays !== undefined &&
      (!Array.isArray(input.delays) || input.delays.length < 1 || input.delays.length > 8)
    )
      throw Error("Invalid survey schedule");
    const delays = structuredClone(input.delays ?? [0, 120, 240]);
    if (
      root.bytes.length < 1 ||
      root.bytes.length > MAX_SAVE ||
      root.tick !== journal.tick ||
      root.hash !== journal.hash ||
      !Number.isSafeInteger(root.tick) ||
      root.tick < 0 ||
      root.tick > 36000 ||
      !/^[0-9a-f]{16}$/.test(root.hash) ||
      typeof history !== "string" ||
      history.length > 250000 ||
      !/^mission-[1-9][0-9]{0,8}$/.test(plan.id) ||
      !Number.isSafeInteger(plan.ticks) ||
      plan.ticks < 1 ||
      plan.ticks > 10000 ||
      !Array.isArray(plan.visits) ||
      plan.visits.length < 1 ||
      plan.visits.length > 12 ||
      !Array.isArray(plan.arrivals) ||
      plan.arrivals.length !== plan.visits.length
    )
      throw Error("Forecast root or itinerary binding");
    if (!preparedFlight) {
      const [flightBytes, pack] = await Promise.all([
        pin(input.flightBytes, atlasPin.flightSha256, 16 * 1024 * 1024),
        pin(input.pack, atlasPin.packSha256, 32 * 1024 * 1024),
      ]);
      const instantiate = await AtlasFlight.prepare({ flightBytes, pack, destinations });
      preparedFlight = { bytes: flightBytes, pack, instantiate };
    } else if (
      !(input.flightBytes instanceof ArrayBuffer) ||
      !(input.pack instanceof ArrayBuffer) ||
      !equalStateBytes(new Uint8Array(input.flightBytes), new Uint8Array(preparedFlight.bytes)) ||
      !equalStateBytes(new Uint8Array(input.pack), new Uint8Array(preparedFlight.pack))
    )
      throw Error("Forecast asset binding");
    const flight = preparedFlight.instantiate();
    const schedule = flight.surveySchedule(HORIZON, 120, delays);
    const [original, optimized] = await Promise.all([sourceInstance(), candidateInstance()]);
    flight.restore(history);
    const prior = flight.history();
    const a = new ResidentTimeline(original, destinations),
      b = new ResidentTimeline(optimized, destinations);
    a.restore(journal, prior);
    b.restore(journal, prior);
    let exactBoundaries = 0;
    const check = () => {
      if (
        a.tick !== b.tick ||
        a.hash !== b.hash ||
        !equalStateBytes(original.save(), optimized.save()) ||
        !equal(a.history(), b.history())
      )
        throw Error("Joint survey replay mismatch");
      exactBoundaries++;
    };
    check();
    if (
      !equalStateBytes(root.bytes, original.save()) ||
      a.tick !== root.tick ||
      a.hash !== root.hash ||
      flight.pose().digest !== plan.start
    )
      throw Error("Joint forecast root mismatch");
    // Recompile from the actual source flight history, not a caller-declared
    // terminal receipt. The private preview serial may differ from the live one.
    const p = flight.preview(plan.visits);
    if (
      p.start !== plan.start ||
      p.end !== plan.end ||
      p.ticks !== plan.ticks ||
      !equal(p.visits, plan.visits) ||
      !equal(p.arrivals, plan.arrivals)
    )
      throw Error("Joint flight preview mismatch");
    a.startFlight(p);
    b.startFlight(p);
    flight.approve(p.id);
    let receipt: MissionReceipt | null = null;
    while (flight.running) {
      const before = flight.pose().tick;
      receipt = flight.advance(120);
      const n = flight.pose().tick - before;
      a.flightTicks(n);
      b.flightTicks(n);
      check();
    }
    if (!receipt || receipt.status !== "verified" || receipt.actualEnd !== plan.end)
      throw Error("Joint flight incomplete");
    a.endFlight(receipt);
    b.endFlight(receipt);
    check();
    // Three alternatives share the exact private flight endpoint, including
    // earlier active task observations. Every fork restores exact source bytes
    // and metadata. No historical replay per alternative, no live commit.
    const baseTick = a.tick;
    const alternatives: SurveyAlternative[] = [];
    const [left, right] = await Promise.all([sourceInstance(), candidateInstance()]);
    const x = a.forkForecast(left),
      y = b.forkForecast(right);
    for (const [index, branch] of schedule.branches.entries()) {
      const delayTicks = branch.delay;
      // Execute the compiler's shared prefix exactly once, with original parity.
      for (let step = 0; step < branch.sharedSteps; step++) {
        a.idle(schedule.quantum);
        b.idle(schedule.quantum);
        check();
      }
      if (index > 0 || branch.sharedSteps > 0) {
        a.rebaseForecastFork(x);
        b.rebaseForecastFork(y);
      }
      let boundaries = 0;
      const match = () => {
        if (
          x.tick !== y.tick ||
          x.hash !== y.hash ||
          !equalStateBytes(left.save(), right.save()) ||
          !equal(x.history(), y.history())
        )
          throw Error("Joint alternative replay mismatch");
        boundaries++;
      };
      match();
      const dispatchTick = x.tick,
        dispatchHash = x.hash;
      const aa = x.dispatchSurvey(receipt),
        bb = y.dispatchSurvey(receipt);
      if (!equal(aa, bb)) throw Error("Joint assignment mismatch");
      match();
      for (let n = 0; n < branch.branchSteps; n++) {
        x.idle(schedule.quantum);
        y.idle(schedule.quantum);
        match();
      }
      if (x.tick !== baseTick + HORIZON) throw Error("Joint alternative horizon mismatch");
      const final = x.history();
      const assignments = aa.map((item) => {
        const task = final.find((t) => t.id === item.task.id);
        if (!task) throw Error("Joint task observation missing");
        return { assignment: item.assignment, task };
      });
      alternatives.push({
        delayTicks,
        dispatchTick,
        dispatchHash,
        endTick: x.tick,
        endHash: x.hash,
        assignments,
        arrived: assignments.filter((t) => t.task.status === "arrived").length,
        total: assignments.length,
        exactBoundaries: boundaries,
      });
    }
    const first = alternatives[0];
    return {
      planId: plan.id,
      flightStart: plan.start,
      flightEnd: plan.end,
      flightTicks: p.ticks,
      rootTick: root.tick,
      rootHash: root.hash,
      dispatchTick: first.dispatchTick,
      dispatchHash: first.dispatchHash,
      endTick: first.endTick,
      endHash: first.endHash,
      horizon: HORIZON,
      assignments: first.assignments,
      alternatives,
      exactBoundaries: exactBoundaries + alternatives.reduce((n, r) => n + r.exactBoundaries, 0),
      sharedResidentTicks: schedule.reusedTicks,
      predictionEngine: mode === 4 ? "component-path" : "original",
    };
  };
}
