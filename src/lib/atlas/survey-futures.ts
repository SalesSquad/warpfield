import { AtlasFlight, type MissionPreview, type MissionReceipt } from "./authority.ts";
import { ResidentTimeline, type ResidentJournal, type GroundTask } from "./timeline.ts";
import { atlasPin } from "./pin.ts";
import { equalStateBytes, type ResidentRoot } from "./resident-dag.mjs";
import type { AtlasWorld, Destination, Vec3 } from "./assets.ts";
import {
  prepareResidentExecution,
  type FutureSource,
  type PreparedResidentExecution,
} from "./resident-futures.ts";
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
  memory?: { reusedAlternatives: number; freshBoundaries: number };
};
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const MAX_MEMO_TEXT = 512 * 1024;
// Only plain, losslessly JSON-encodable values qualify for memoization.
// Unsupported values take the existing full validation/replay path.
function memoText(value: unknown): string | null {
  let nodes = 0,
    chars = 0;
  // Validate before stringify: Date.toJSON and other nonplain objects must
  // not alias their JSON projections. Bound traversal, including cycles.
  const stack: unknown[] = [value];
  try {
    while (stack.length) {
      const v = stack.pop();
      if (++nodes > 50000) return null;
      if (typeof v === "string") {
        chars += v.length;
      } else if (typeof v === "number") {
        if (!Number.isFinite(v) || Object.is(v, -0)) return null;
      } else if (v !== null && typeof v === "object") {
        const keys = Object.keys(v);
        if (Array.isArray(v)) {
          if (
            keys.length !== v.length ||
            keys.length > 50000 ||
            keys.some((k, i) => k !== String(i))
          )
            return null;
        } else if (Object.getPrototypeOf(v) !== Object.prototype) return null;
        if (keys.length + stack.length + nodes > 50000) return null;
        for (const k of keys) {
          chars += k.length;
          stack.push((v as Record<string, unknown>)[k]);
        }
      } else if (v !== null && typeof v !== "boolean") return null;
      if (chars > MAX_MEMO_TEXT) return null;
    }
    const result = JSON.stringify(value);
    return result.length <= MAX_MEMO_TEXT ? result : null;
  } catch {
    return null;
  }
}
type SurveyMemory = {
  root: ResidentRoot;
  key: string;
  history: string;
  flightBoundaries: number;
  alternatives: SurveyAlternative[];
};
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
  return createPreparedSurveyForecastSession(await prepareResidentExecution(assets));
}
export function createPreparedSurveyForecastSession(
  prepared: PreparedResidentExecution,
  options: { reportMemory?: boolean } = {},
) {
  const reportMemory = options.reportMemory === true;
  let memory: SurveyMemory | null = null;
  const world = JSON.parse(prepared.worldText) as AtlasWorld;
  const mode = prepared.hasComponent ? 4 : 0;
  const destinations = atlasPin.destinations.map((d) => {
    const poi = world.pois.find((p) => p.id.toLowerCase().replaceAll("_", "-") === d.id);
    if (!poi) throw Error("Forecast destination binding");
    return { ...d, position: [...d.position] as Vec3, poi };
  }) as Destination[];
  const sourceInstance = prepared.original.instantiate;
  const candidateInstance = prepared.candidate.instantiate;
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
      !(root.bytes instanceof Uint8Array) ||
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
    const key = memoText([journal, plan]);
    const priorMemory =
      key !== null &&
      memory &&
      memory.key === key &&
      memory.history === history &&
      memory.root.tick === root.tick &&
      memory.root.hash === root.hash &&
      equalStateBytes(memory.root.bytes, root.bytes)
        ? memory
        : null;
    const known = new Map(priorMemory?.alternatives.map((a) => [a.delayTicks, a]) ?? []);
    const missing = schedule.branches.filter((b) => !known.has(b.delay)).map((b) => b.delay);
    const reusedAlternatives = schedule.branches.length - missing.length;
    const finish = (flightBoundaries: number, freshBoundaries: number): SurveyForecast => {
      const alternatives = schedule.branches.map((b) => structuredClone(known.get(b.delay)!));
      const first = alternatives[0];
      // Logical coverage of the requested schedule, not a count of fresh
      // executions. Fresh comparisons are reported separately.
      const exactBoundaries =
        flightBoundaries +
        schedule.branches.reduce((n, b) => n + b.sharedSteps, 0) +
        alternatives.reduce((n, r) => n + r.exactBoundaries, 0);
      if (key !== null) {
        const retained = [...known.values()];
        if (memoText(retained) !== null)
          memory = {
            root: { ...root, bytes: root.bytes.slice() },
            key,
            history,
            flightBoundaries,
            alternatives: structuredClone(retained),
          };
        else memory = null;
      } else memory = null;
      return {
        planId: plan.id,
        flightStart: plan.start,
        flightEnd: plan.end,
        flightTicks: plan.ticks,
        rootTick: root.tick,
        rootHash: root.hash,
        dispatchTick: first.dispatchTick,
        dispatchHash: first.dispatchHash,
        endTick: first.endTick,
        endHash: first.endHash,
        horizon: HORIZON,
        assignments: first.assignments,
        alternatives,
        exactBoundaries,
        sharedResidentTicks: schedule.reusedTicks,
        predictionEngine: mode === 4 ? "component-path" : "original",
        ...(reportMemory ? { memory: { reusedAlternatives, freshBoundaries } } : {}),
      };
    };
    if (missing.length === 0 && priorMemory) return finish(priorMemory.flightBoundaries, 0);
    const pending = flight.surveySchedule(HORIZON, 120, missing);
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
    const flightBoundaries = exactBoundaries;
    if (priorMemory && priorMemory.flightBoundaries !== flightBoundaries)
      throw Error("Joint survey memory mismatch");
    // Three alternatives share the exact private flight endpoint, including
    // earlier active task observations. Every fork restores exact source bytes
    // and metadata. No historical replay per alternative, no live commit.
    const baseTick = a.tick;
    let alternativeBoundaries = 0;
    const [left, right] = await Promise.all([sourceInstance(), candidateInstance()]);
    const x = a.forkForecast(left),
      y = b.forkForecast(right);
    for (const [index, branch] of pending.branches.entries()) {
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
      alternativeBoundaries += boundaries;
      known.set(delayTicks, {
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
    return finish(flightBoundaries, exactBoundaries + alternativeBoundaries);
  };
}
