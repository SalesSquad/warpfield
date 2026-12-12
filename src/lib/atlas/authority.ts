import { atlasPin } from "./pin.ts";
import type { AtlasAssets, Destination, Vec3 } from "./assets.ts";
type ABI = {
  wf_init(): number;
  wf_get(f: number): bigint;
  wf_atlas_load_begin(n: number): number;
  wf_atlas_load_byte(i: number, b: number): number;
  wf_atlas_install(): number;
  wf_atlas_enable_catalog(): number;
  wf_atlas_count(): number;
  wf_atlas_destination(i: number, f: number): bigint;
  wf_atlas_program_begin(): number;
  wf_atlas_program_add(i: number, dwell: number): number;
  wf_atlas_program_finalize(): number;
  wf_atlas_get(f: number): bigint;
  wf_atlas_waypoint(i: number, f: number): bigint;
  wf_atlas_visit(i: number, f: number): bigint;
  wf_atlas_commit(start: bigint, end: bigint): number;
  wf_atlas_step(): number;
  wf_atlas_cancel(): void;
  wf_survey_schedule_compile(horizon: number, quantum: number, mask: number): number;
  wf_survey_schedule_get(index: number, field: number): number;
};
const ok = (v: number, why: string) => {
  if (v !== 1) throw Error(why);
};
export const digestHex = (v: bigint) => BigInt.asUintN(64, v).toString(16).padStart(16, "0");
const fromHex = (s: string) => BigInt.asIntN(64, BigInt("0x" + s));
const MAX_JOURNAL = 24,
  MAX_TICKS = 10000;
// Preserve the original storage namespace across this replay-compatible upgrade.
const LEGACY_FLIGHT_SHA = "b529a8e66c8b4cc65785bdf79a7d6af5b5c2a8e2968159db2a532ce50bfc6f5f";
const acceptedFlightSha = (sha: unknown) =>
  sha === atlasPin.flightSha256 ||
  sha === "ba1ff2c933137ba4433bbb57c909bd5b9142598d74bd7fe67766bd504f8b3a54" ||
  sha === "77cdd01fb8d576f22a6e0ff68c936c5c49256e96e5ae6371fb076c09a69c9f10" ||
  sha === LEGACY_FLIGHT_SHA ||
  sha === "f73a1d4879dc1feb9519d6b60857b9f0505766aa76837e8d71c5bcc7f45373e7" ||
  sha === "ba6253fc8b40e87860bebda76870dd9decbe0699ffdee6f8aeaf53a4bc029ceb" ||
  sha === "abce931e9e0f7164470480c95d2ca5d439595b1c08ed98ccb1efc62e2dd4014c" ||
  sha === "73be408084d0683ba9e70afc268001c5d2bbdd6371f6005eb20591fa3b0c6f04" ||
  sha === "1247e0b06c5a75fb0c8f257b1ab8acc5e5ae5f952c47be2c732ca8a7ea48aebb" ||
  sha === "c6fa4c9a06ebba2b47eb40a7eacc5d86668bb1d4ce8130fd60c183349177cf58" ||
  sha === "02f4f0a12e0a187860d0bb78c51902a8822f2946831c576d0f50580ec8312f6e" ||
  sha === "0ddea43a0b359fb0682dc3c7d6579b18403c24ea2dfecd54afa10547c76836ae";
export const STORE_KEY =
  "warpfield.atlas.experience.v1." + atlasPin.packageId + "." + LEGACY_FLIGHT_SHA;
export type Visit = { id: string; dwell: number };
export type SurveySchedule = {
  horizon: number;
  quantum: number;
  denseTicks: number;
  actualTicks: number;
  reusedTicks: number;
  branches: { delay: number; sharedSteps: number; branchSteps: number }[];
};
// Saved itinerary requests are recompiled at the current authority root.
const MAX_HINT_ROUTES = 4;

export type MissionPreview = {
  id: string;
  visits: Visit[];
  start: string;
  end: string;
  ticks: number;
  work: number;
  reusedWork: number;
  reusedVisits: number;
  points: Vec3[];
  arrivals: number[];
};
export type MissionReceipt = {
  schema: "warpfield.atlas.mission/v1";
  id: string;
  packageId: string;
  packSha256: string;
  flightSha256: string;
  visits: Visit[];
  start: string;
  plannedEnd: string;
  actualEnd: string;
  plannedTicks: number;
  executedTicks: number;
  completedVisits: string[];
  status: "verified" | "interrupted";
  observedResidentTick?: number;
  observedResidentHash?: string;
};
type Active = { plan: MissionPreview; cursor: number };
export class AtlasFlight {
  private a: ABI;
  private pending: MissionPreview | null = null;
  private active: Active | null = null;
  private serial = 0;
  private faulted = false;
  private journal: MissionReceipt[] = [];
  readonly destinations: Destination[];
  private constructor(a: ABI, destinations: Destination[]) {
    this.a = a;
    this.destinations = structuredClone(destinations);
  }
  static async create(assets: Pick<AtlasAssets, "flightBytes" | "pack" | "destinations">) {
    return (await AtlasFlight.prepare(assets))();
  }
  /** Immutable compiled code can be shared; every call owns a fresh authority. */
  static async prepare(assets: Pick<AtlasAssets, "flightBytes" | "pack" | "destinations">) {
    const bytes = assets.flightBytes.slice(0),
      pack = assets.pack.slice(0),
      destinations = structuredClone(assets.destinations);
    const module = await WebAssembly.compile(bytes);
    if (WebAssembly.Module.imports(module).length) throw Error("Unexpected flight imports");
    return () => {
      const a = new WebAssembly.Instance(module, {}).exports as unknown as ABI;
      ok(a.wf_init(), "Authority initialization failed");
      const b = new Uint8Array(pack);
      ok(a.wf_atlas_load_begin(b.length), "Pack length rejected");
      for (let i = 0; i < b.length; i++) ok(a.wf_atlas_load_byte(i, b[i]), "Pack byte rejected");
      ok(a.wf_atlas_install(), "Pack admission failed");
      if (a.wf_atlas_count() !== destinations.length) throw Error("Destination count mismatch");
      destinations.forEach((d, i) =>
        d.position.forEach((v, j) => {
          if (a.wf_atlas_destination(i, j) !== BigInt(v)) throw Error("Destination table mismatch");
        }),
      );
      return new AtlasFlight(a, destinations);
    };
  }
  /** Advisory schedule only. No flight/ground commands are executed here. */
  surveySchedule(horizon: number, quantum: number, delays: readonly number[]): SurveySchedule {
    if (
      !Number.isSafeInteger(horizon) ||
      horizon < 1 ||
      horizon > 1920 ||
      !Number.isSafeInteger(quantum) ||
      quantum < 1 ||
      quantum > 120 ||
      horizon % quantum ||
      horizon / quantum > 16 ||
      !Array.isArray(delays) ||
      delays.length < 1 ||
      delays.length > 8 ||
      delays.some((d) => !Number.isSafeInteger(d) || d < 0 || d >= horizon || d % quantum !== 0) ||
      new Set(delays).size !== delays.length
    )
      throw Error("Invalid survey schedule");
    const mask = delays.reduce((m, d) => m | (1 << (d / quantum)), 0);
    const n = this.a.wf_survey_schedule_compile(horizon, quantum, mask);
    if (n !== delays.length) throw Error("Survey schedule refused");
    const get = (i: number, f: number) => this.a.wf_survey_schedule_get(i, f);
    const denseTicks = get(-1, 2),
      actualTicks = get(-1, 3),
      reusedTicks = get(-1, 4);
    const branches = Array.from({ length: n }, (_, i) => ({
      delay: get(i, 0),
      sharedSteps: get(i, 1),
      branchSteps: get(i, 2),
    }));
    // Independently validate the ABI shape and demand accounting before running it.
    let previous = 0,
      work = 0;
    const sorted = [...delays].sort((a, b) => a - b);
    for (const [i, b] of branches.entries()) {
      if (
        b.delay !== sorted[i] ||
        b.sharedSteps !== (b.delay - previous) / quantum ||
        b.branchSteps !== (horizon - b.delay) / quantum
      )
        throw Error("Survey schedule binding");
      previous = b.delay;
      work += (b.sharedSteps + b.branchSteps) * quantum;
    }
    if (
      get(-1, 0) !== horizon ||
      get(-1, 1) !== quantum ||
      denseTicks !== horizon * n ||
      actualTicks !== work ||
      reusedTicks !== denseTicks - work ||
      get(-1, 5) !== previous / quantum
    )
      throw Error("Survey schedule accounting");
    return { horizon, quantum, denseTicks, actualTicks, reusedTicks, branches };
  }
  // Immutable published proofs are bound to exact pack bytes inside WASM.
  // They do not import commands or approvals from browser storage.
  enablePublishedCatalog(): number {
    if (this.active || this.pending || this.faulted) return 0;
    return typeof this.a.wf_atlas_enable_catalog === "function"
      ? this.a.wf_atlas_enable_catalog()
      : 0;
  }
  pose() {
    return {
      tick: Number(this.a.wf_get(0)),
      position: [1, 2, 3].map((i) => Number(this.a.wf_get(i))) as Vec3,
      digest: digestHex(this.a.wf_get(10)),
    };
  }
  history() {
    return structuredClone(this.journal);
  }
  get running() {
    return this.active !== null;
  }
  progress() {
    return this.active
      ? {
          executed: this.active.cursor,
          total: this.active.plan.ticks,
          completed: Number(this.a.wf_atlas_get(9)),
        }
      : null;
  }
  invalidate() {
    if (this.active) throw Error("Mission running");
    this.pending = null;
    this.a.wf_atlas_cancel();
  }
  preview(visits: Visit[]): MissionPreview {
    if (this.faulted) throw Error("Authority faulted; reopen the session");
    if (this.active) throw Error("Mission already running");
    if (this.journal.length >= MAX_JOURNAL)
      throw Error("Local journal is full; export it before resetting");
    this.invalidate();
    if (!Array.isArray(visits) || visits.length < 1 || visits.length > 12)
      throw Error("Choose 1–12 visits");
    const start = this.pose().digest;
    ok(this.a.wf_atlas_program_begin(), "Cannot begin program");
    for (const v of visits) {
      const i = this.destinations.findIndex((d) => d.id === v.id);
      if (i < 0 || !Number.isSafeInteger(v.dwell) || v.dwell < 1 || v.dwell > 480)
        throw Error("Invalid visit");
      ok(this.a.wf_atlas_program_add(i, v.dwell), "Visit rejected");
    }
    ok(this.a.wf_atlas_program_finalize(), "No verified route for this itinerary");
    const ticks = Number(this.a.wf_atlas_get(0)),
      n = Number(this.a.wf_atlas_get(3));
    if (
      !Number.isSafeInteger(ticks) ||
      ticks < 1 ||
      ticks > MAX_TICKS ||
      n !== ticks + 1 ||
      digestHex(this.a.wf_atlas_get(1)) !== start ||
      this.pose().digest !== start
    )
      throw Error("Invalid preview receipt");
    const points = Array.from(
      { length: n },
      (_, i) => [0, 1, 2].map((j) => Number(this.a.wf_atlas_waypoint(i, j))) as Vec3,
    );
    if (points.some((p) => !p.every(Number.isSafeInteger))) throw Error("Invalid preview path");
    const arrivals = visits.map((v, i) => {
      if (this.a.wf_atlas_visit(i, 0) !== BigInt(this.destinations.findIndex((d) => d.id === v.id)))
        throw Error("Visit binding mismatch");
      const k = Number(this.a.wf_atlas_visit(i, 1));
      if (!Number.isSafeInteger(k) || k < 1 || k > ticks) throw Error("Visit tick mismatch");
      return k;
    });
    const work = Number(this.a.wf_atlas_get(4));
    const reusedWork = Number(this.a.wf_atlas_get(10));
    const reusedVisits = Number(this.a.wf_atlas_get(11));
    if (
      ![work, reusedWork, reusedVisits].every(Number.isSafeInteger) ||
      work < 0 ||
      reusedWork < 0 ||
      reusedWork > work ||
      reusedVisits < 0 ||
      reusedVisits > visits.length
    )
      throw Error("Invalid compilation work receipt");
    this.pending = {
      id: "mission-" + ++this.serial,
      visits: structuredClone(visits),
      start,
      end: digestHex(this.a.wf_atlas_get(2)),
      ticks,
      work,
      reusedWork,
      reusedVisits,
      points,
      arrivals,
    };
    return structuredClone(this.pending);
  }
  // Warm only through the canonical compiler. A persisted hint is not a plan
  // and cannot mutate live state, journal, or user-visible approval sequence.
  warmHints(routes: readonly Visit[][]): number {
    if (this.active || this.pending || this.faulted) return 0;
    const serial = this.serial;
    let warmed = 0;
    for (const visits of routes.slice(0, MAX_HINT_ROUTES)) {
      try {
        this.preview(visits);
        warmed++;
      } catch {
        /* Infeasible or invalid hint: use ordinary cold compilation. */
      } finally {
        this.invalidate();
        this.serial = serial;
      }
    }
    return warmed;
  }
  approve(id: string) {
    const p = this.pending;
    if (this.faulted || this.active || !p || p.id !== id || this.pose().digest !== p.start)
      throw Error("Stale approval");
    ok(this.a.wf_atlas_commit(fromHex(p.start), fromHex(p.end)), "Authority rejected approval");
    this.pending = null;
    this.active = { plan: p, cursor: 0 };
  }
  advance(n = 1): MissionReceipt | null {
    if (!Number.isSafeInteger(n) || n < 0 || n > 120) throw Error("Invalid batch");
    if (!this.active) return null;
    const r = this.active;
    try {
      for (let i = 0; i < n && r.cursor < r.plan.ticks; i++) {
        ok(this.a.wf_atlas_step(), "Verified execution rejected");
        r.cursor++;
        const actual = this.pose().position;
        if (actual.some((v, j) => v !== r.plan.points[r.cursor][j])) throw Error("Trace diverged");
      }
      if (r.cursor === r.plan.ticks) {
        if (this.a.wf_atlas_get(7) !== 1n || this.pose().digest !== r.plan.end)
          throw Error("Terminal digest diverged");
        return this.finish("verified");
      }
      return null;
    } catch (e) {
      this.a.wf_atlas_cancel();
      this.active = null;
      this.pending = null;
      this.faulted = true;
      throw e;
    }
  }
  cancel() {
    if (!this.active) {
      this.invalidate();
      return null;
    }
    return this.finish("interrupted");
  }
  private finish(status: MissionReceipt["status"]): MissionReceipt {
    const r = this.active;
    if (!r) throw Error("No running mission");
    this.a.wf_atlas_cancel();
    const completedVisits = r.plan.visits
      .filter((_, i) => r.plan.arrivals[i] <= r.cursor)
      .map((v) => v.id);
    if (BigInt(completedVisits.length) !== this.a.wf_atlas_get(9))
      throw Error("Visit evidence mismatch");
    const receipt: MissionReceipt = {
      schema: "warpfield.atlas.mission/v1",
      id: r.plan.id,
      packageId: atlasPin.packageId,
      packSha256: atlasPin.packSha256,
      flightSha256: atlasPin.flightSha256,
      visits: r.plan.visits,
      start: r.plan.start,
      plannedEnd: r.plan.end,
      actualEnd: this.pose().digest,
      plannedTicks: r.plan.ticks,
      executedTicks: r.cursor,
      completedVisits,
      status,
    };
    this.active = null;
    this.pending = null;
    this.journal.push(structuredClone(receipt));
    return receipt;
  }
  annotateResident(receipt: MissionReceipt, tick: number, hash: string) {
    const last = this.journal.at(-1);
    if (
      !last ||
      last.id !== receipt.id ||
      last.actualEnd !== receipt.actualEnd ||
      !Number.isSafeInteger(tick) ||
      tick < 0 ||
      !/^[a-f0-9]{16}$/.test(hash)
    )
      throw Error("Invalid observation");
    last.observedResidentTick = tick;
    last.observedResidentHash = hash;
  }
  serialize() {
    return JSON.stringify({
      schema: "warpfield.atlas.history/v1",
      packageId: atlasPin.packageId,
      flightSha256: atlasPin.flightSha256,
      receipts: this.journal,
    });
  }
  // Reconstruct from genesis on an independent newly created instance before replacing UI state.
  // Local history is replay-verified, not an authenticated user record.
  restore(raw: string) {
    if (this.journal.length || this.active || this.pending)
      throw Error("Restore requires fresh authority");
    if (raw.length > 250000) throw Error("History too large");
    const a = JSON.parse(raw);
    if (
      a.schema !== "warpfield.atlas.history/v1" ||
      a.packageId !== atlasPin.packageId ||
      !acceptedFlightSha(a.flightSha256) ||
      !Array.isArray(a.receipts) ||
      a.receipts.length > MAX_JOURNAL
    )
      throw Error("History identity mismatch");
    let total = 0;
    for (const expected of a.receipts as MissionReceipt[]) {
      if (
        expected.schema !== "warpfield.atlas.mission/v1" ||
        expected.packageId !== atlasPin.packageId ||
        expected.packSha256 !== atlasPin.packSha256 ||
        !acceptedFlightSha(expected.flightSha256) ||
        !["verified", "interrupted"].includes(expected.status) ||
        !Number.isSafeInteger(expected.executedTicks) ||
        expected.executedTicks < 0 ||
        expected.executedTicks > MAX_TICKS
      )
        throw Error("Invalid history record");
      total += expected.executedTicks;
      if (total > 100000) throw Error("History replay budget");
      const serial = /^mission-([1-9][0-9]{0,8})$/.exec(expected.id);
      if (!serial || Number(serial[1]) <= this.serial) throw Error("Invalid history sequence");
      this.serial = Number(serial[1]) - 1;
      const p = this.preview(expected.visits);
      if (
        p.id !== expected.id ||
        p.start !== expected.start ||
        p.end !== expected.plannedEnd ||
        p.ticks !== expected.plannedTicks ||
        expected.executedTicks > p.ticks ||
        (expected.status === "verified") !== (expected.executedTicks === p.ticks)
      )
        throw Error("History preview mismatch");
      this.approve(p.id);
      let remaining = expected.executedTicks,
        actual: MissionReceipt | null = null;
      while (remaining > 0) {
        const n = Math.min(remaining, 120);
        actual = this.advance(n);
        remaining -= n;
      }
      if (!actual) actual = this.cancel();
      if (
        !actual ||
        actual.actualEnd !== expected.actualEnd ||
        actual.status !== expected.status ||
        JSON.stringify(actual.completedVisits) !== JSON.stringify(expected.completedVisits)
      )
        throw Error("History replay mismatch");
      if (
        expected.observedResidentTick !== undefined &&
        expected.observedResidentHash !== undefined
      )
        this.annotateResident(actual, expected.observedResidentTick, expected.observedResidentHash);
      // Preserve source identity of a fully replay-verified historical receipt.
      // The append-only checkpoint store must not rewrite earlier records.
      this.journal[this.journal.length - 1].flightSha256 = expected.flightSha256;
    }
    return this.history();
  }
}
