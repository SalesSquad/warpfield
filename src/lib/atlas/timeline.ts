import { atlasPin } from "./pin.ts";
import { residentPin } from "./resident-pin.ts";
import { assignGroundChecks } from "./assignment.ts";
import { equalStateBytes } from "./resident-dag.mjs";
import type { Destination, Vec3 } from "./assets.ts";
import type { MissionPreview, MissionReceipt, Visit } from "./authority.ts";

/** Subset of the pinned original og-sim ABI; no replacement simulation. */
export type Actor = {
  id: number;
  kind: string;
  name: string;
  pos: Vec3;
  log?: [number, string, string][];
};
export type Snapshot = { tick: number; agents: Actor[] };
export type Sim = {
  tick(n: number): void;
  tickCount(): number;
  hash(): string;
  snapshot(): Snapshot;
  command(obj: unknown): { ok: boolean; code: number };
  save?(): Uint8Array;
  restore?(bytes: Uint8Array): boolean;
};
export type GroundTask = {
  id: string;
  agent: number;
  poiId: string;
  tick: number;
  deadline: number;
  code: number;
  status: "traveling" | "arrived" | "off-target" | "timeout";
  observed?: {
    tick: number;
    eventTick: number | null;
    position: Vec3;
    distance: number;
  };
  survey?: { missionId: string; flightDigest: string };
};
type Call = {
  kind: "call";
  tick: number;
  agent: number;
  poiId: string;
  before: string;
  after: string;
  survey?: { missionId: string; flightDigest: string };
};
type Boundary = {
  kind: "flight-start" | "flight-end";
  tick: number;
  missionId: string;
  flightDigest: string;
  residentHash: string;
};
type Event = Call | Boundary;
export type ResidentJournal = {
  schema: "warpfield.atlas.resident-replay/v1";
  packageId: string;
  residentSha256: string;
  baseFlights: number;
  tick: number;
  hash: string;
  events: Event[];
};
const MAX_TICK = 36000,
  MAX_EVENTS = 256,
  MAX_TASKS = 12,
  CALL_TICKS = 2400;
const isHash = (s: unknown): s is string => typeof s === "string" && /^[a-f0-9]{16}$/.test(s);
const int = (n: unknown, min: number, max: number): n is number =>
  Number.isSafeInteger(n) && Number(n) >= min && Number(n) <= max;

export function remainingVisits(r: MissionReceipt): Visit[] {
  if (
    r.status !== "interrupted" ||
    r.completedVisits.length > r.visits.length ||
    r.completedVisits.some((v, i) => v !== r.visits[i].id)
  )
    throw Error("Receipt does not contain a valid interrupted prefix");
  return structuredClone(r.visits.slice(r.completedVisits.length));
}

/** Deterministic resident command replay + flight boundary verification.
 * Idle ticks are explicit journal time. While flying, the caller advances one
 * 30Hz resident tick per two accepted 60Hz flight ticks (carried remainder).
 * No shared physics or continuous resident collision claim.
 */
export class ResidentTimeline {
  private events: Event[] = [];
  private tasks: GroundTask[] = [];
  private inFlight: {
    id: string;
    tick: number;
    start: string;
    phase: number;
    accepted: number;
    planned: number;
  } | null = null;
  private phase = 0;
  private faulted = false;
  private requireHealthy() {
    if (this.faulted) throw Error("Resident authority faulted; reopen from a verified journal");
  }
  private readonly genesis: string;
  private baseFlights: number;
  private readonly destinations: Destination[];
  private readonly sim: Sim;
  private forecastParent: ResidentTimeline | null = null;
  constructor(sim: Sim, destinations: Destination[], baseFlights = 0) {
    this.sim = sim;
    if (sim.tickCount() !== 0 || !isHash(sim.hash()) || !int(baseFlights, 0, 24))
      throw Error("Resident timeline requires fresh source authority");
    this.genesis = sim.hash();
    this.baseFlights = baseFlights;
    this.destinations = structuredClone(destinations);
  }
  /** Copy an already replay-verified timeline into a separate fresh simulator.
   * For isolated forecasts only: no persistent receipt or live authority is
   * granted by copying. Preserve the carried half-tick and task observations.
   */
  forkForecast(sim: Sim): ResidentTimeline {
    this.requireHealthy();
    if (this.inFlight || sim === this.sim || !this.sim.save || !sim.save || !sim.restore)
      throw Error("Forecast fork unavailable");
    const out = new ResidentTimeline(sim, this.destinations, this.baseFlights);
    if (out.genesis !== this.genesis) throw Error("Forecast fork source mismatch");
    out.forecastParent = this;
    this.rebaseForecastFork(out);
    return out;
  }
  /** Reuse only a fork created by this exact parent. Never reset a live
   * timeline or an unrelated fork. A failed reset permanently faults it. */
  rebaseForecastFork(out: ResidentTimeline): void {
    this.requireHealthy();
    out.requireHealthy();
    const sim = out.sim;
    if (
      out.forecastParent !== this ||
      this.inFlight ||
      out.inFlight ||
      sim === this.sim ||
      !this.sim.save ||
      !sim.save ||
      !sim.restore
    )
      throw Error("Forecast fork unavailable");
    const bytes = this.sim.save();
    const events = structuredClone(this.events),
      tasks = structuredClone(this.tasks);
    try {
      if (
        !bytes.length ||
        bytes.length > 2 * 1024 * 1024 ||
        !sim.restore(bytes) ||
        sim.tickCount() !== this.tick ||
        sim.hash() !== this.hash ||
        !equalStateBytes(sim.save(), bytes)
      )
        throw Error("Forecast fork state mismatch");
    } catch (error) {
      out.faulted = true;
      throw error;
    }
    out.baseFlights = this.baseFlights;
    out.phase = this.phase;
    out.events = events;
    out.tasks = tasks;
  }
  get exhausted() {
    return this.sim.tickCount() >= MAX_TICK;
  }
  get tick() {
    return this.sim.tickCount();
  }
  get hash() {
    return this.sim.hash();
  }
  get flying() {
    return this.inFlight !== null;
  }
  history() {
    return structuredClone(this.tasks);
  }
  private append(e: Event) {
    if (this.events.length >= MAX_EVENTS) throw Error("Resident journal full");
    this.events.push(e);
  }
  private observation(s: Snapshot) {
    for (const t of this.tasks) {
      if (t.status !== "traveling" || s.tick <= t.tick) continue;
      const a = s.agents.find((v) => v.id === t.agent);
      const d = this.destinations.find((v) => v.id === t.poiId);
      if (!a || !d || a.pos.length !== 3 || !a.pos.every(Number.isFinite))
        throw Error("Invalid resident snapshot");
      const event = a.log?.find(
        ([tick, kind, detail]) =>
          tick >= t.tick && tick <= s.tick && kind === "arrived" && detail === "call",
      );
      const distance = Math.hypot(a.pos[0] - d.poi.pos[0], a.pos[2] - d.poi.pos[2]);
      if (event || s.tick >= t.deadline) {
        // The source's arrived/call event is necessary; geometric proximity
        // alone (including standing near the target at issue) is not enough.
        t.status = event ? (distance <= 0.75 ? "arrived" : "off-target") : "timeout";
        t.observed = {
          tick: s.tick,
          eventTick: event?.[0] ?? null,
          position: [...a.pos],
          distance,
        };
      }
    }
  }
  private advance(n: number) {
    this.requireHealthy();
    if (!int(n, 0, MAX_TICK) || this.tick + n > MAX_TICK)
      throw Error("Resident replay budget exceeded");
    const target = this.tick + n;
    while (this.tick < target) {
      const current = this.tick;
      const pending = this.tasks.some((t) => t.status === "traveling");
      // Check every logical tick with live assignments, independent of render
      // batching. Inactive ranges use the source's native bulk advance.
      const k = pending ? 1 : Math.min(target - current, 120);
      this.sim.tick(k);
      if (this.tick !== current + k) throw Error("Resident clock divergence");
      if (pending) this.observation(this.sim.snapshot());
    }
  }
  idle(n: number) {
    this.requireHealthy();
    if (this.inFlight) throw Error("Cannot advance idle clock during flight");
    if (!int(n, 0, 120)) throw Error("Invalid idle batch");
    this.advance(Math.min(n, MAX_TICK - this.tick));
  }
  call(agent: number, poiId: string, survey?: MissionReceipt): GroundTask {
    return this.atomicResident(() => this.issueCall(agent, poiId, survey));
  }
  private issueCall(agent: number, poiId: string, survey?: MissionReceipt): GroundTask {
    this.requireHealthy();
    if (this.inFlight) throw Error("Finish the flight before dispatching residents");
    if (this.tick + CALL_TICKS > MAX_TICK || this.events.length + 3 > MAX_EVENTS)
      throw Error("Resident journal capacity reached; export and reopen");
    const d = this.destinations.find((p) => p.id === poiId);
    const actor = this.sim.snapshot().agents.find((p) => p.id === agent);
    if (!d || !actor || actor.kind !== "villager" || !int(agent, 1, 1_000_000))
      throw Error("Choose a real villager and authored destination");
    if (this.tasks.some((t) => t.agent === agent && t.status === "traveling"))
      throw Error("Resident already has an active assignment");
    if (this.tasks.filter((t) => t.status === "traveling").length >= MAX_TASKS)
      throw Error("Too many active assignments");
    if (
      survey &&
      (!survey.completedVisits.includes(poiId) ||
        !isHash(survey.actualEnd) ||
        !/^mission-[1-9][0-9]{0,8}$/.test(survey.id))
    )
      throw Error("Survey proof does not cover destination");
    const link = survey ? { missionId: survey.id, flightDigest: survey.actualEnd } : undefined;
    const tick = this.tick,
      before = this.hash;
    const r = this.sim.command({
      cmd: "call",
      agent,
      x: d.poi.pos[0],
      z: d.poi.pos[2],
    });
    if (!r.ok || this.tick !== tick || !isHash(this.hash)) throw Error("Resident call rejected");
    this.append({
      kind: "call",
      tick,
      agent,
      poiId,
      before,
      after: this.hash,
      ...(link ? { survey: link } : {}),
    });
    const task: GroundTask = {
      id: "call-" + this.events.length,
      agent,
      poiId,
      tick,
      deadline: tick + CALL_TICKS,
      code: r.code,
      status: "traveling",
      ...(link ? { survey: link } : {}),
    };
    this.tasks.push(task);
    return structuredClone(task);
  }
  /** Match available original villagers to completed aerial visits. The
   * assignment cost is only a geometric estimate; actual arrival is observed. */
  dispatchSurvey(receipt: MissionReceipt) {
    this.requireHealthy();
    if (this.inFlight) throw Error("Finish flight before ground dispatch");
    const previous = this.tasks.filter((t) => t.survey?.missionId === receipt.id);
    const ids = [...new Set(receipt.completedVisits)].filter(
      (id) => !previous.some((t) => t.poiId === id),
    );
    const sites = ids.map((id) => {
      const d = this.destinations.find((d) => d.id === id);
      if (!d) throw Error("Invalid survey target");
      return { id, pos: d.poi.pos };
    });
    const actors = this.sim
      .snapshot()
      .agents.filter(
        (a) =>
          a.kind === "villager" &&
          !this.tasks.some((t) => t.agent === a.id && t.status === "traveling"),
      );
    if (!sites.length) throw Error("No unchecked completed survey stops");
    if (
      this.tick + CALL_TICKS > MAX_TICK ||
      this.events.length + sites.length + 2 > MAX_EVENTS ||
      this.tasks.filter((t) => t.status === "traveling").length + sites.length > MAX_TASKS
    )
      throw Error("Ground dispatch exceeds resident budget");
    const plan = assignGroundChecks(actors, sites);
    return this.atomicResident(() =>
      plan.map((a) => ({
        assignment: a,
        task: this.issueCall(a.agent, a.poiId, receipt),
      })),
    );
  }
  // One source-owned checkpoint per operation, including individual commands.
  private atomicResident<T>(operation: () => T): T {
    this.requireHealthy();
    if (!this.sim.save || !this.sim.restore) throw Error("Atomic resident dispatch unavailable");
    const checkpoint = this.sim.save().slice();
    const before = this.hash,
      tick = this.tick;
    const eventCount = this.events.length,
      taskCount = this.tasks.length;
    try {
      return operation();
    } catch (error) {
      try {
        if (!this.sim.restore(checkpoint) || this.tick !== tick || this.hash !== before)
          throw Error("Checkpoint verification failed");
        this.events.length = eventCount;
        this.tasks.length = taskCount;
      } catch {
        this.faulted = true;
        throw Error("Resident rollback failed; authority faulted");
      }
      throw error;
    }
  }
  validateFlight(p: Pick<MissionPreview, "id" | "start" | "ticks">) {
    this.requireHealthy();
    if (
      this.inFlight ||
      !/^mission-[1-9][0-9]{0,8}$/.test(p.id) ||
      !int(p.ticks, 1, 10000) ||
      !isHash(p.start) ||
      this.tick + Math.floor((this.phase + p.ticks) / 2) > MAX_TICK ||
      this.events.length + 2 > MAX_EVENTS
    )
      throw Error("Joint flight exceeds resident replay budget");
  }
  startFlight(p: Pick<MissionPreview, "id" | "start" | "ticks">) {
    this.validateFlight(p);
    this.append({
      kind: "flight-start",
      tick: this.tick,
      missionId: p.id,
      flightDigest: p.start,
      residentHash: this.hash,
    });
    this.inFlight = {
      id: p.id,
      tick: this.tick,
      start: p.start,
      phase: this.phase,
      accepted: 0,
      planned: p.ticks,
    };
  }
  flightTicks(n: number) {
    this.requireHealthy();
    const f = this.inFlight;
    if (!f || !int(n, 0, 120) || f.accepted + n > f.planned)
      throw Error("No joint flight or invalid accepted tick count");
    this.advance(Math.floor((this.phase + n) / 2));
    this.phase = (this.phase + n) % 2;
    f.accepted += n;
  }
  endFlight(r: MissionReceipt) {
    this.requireHealthy();
    const f = this.inFlight;
    if (
      !f ||
      f.id !== r.id ||
      f.start !== r.start ||
      f.planned !== r.plannedTicks ||
      !isHash(r.actualEnd) ||
      (r.status !== "verified" && r.status !== "interrupted") ||
      (r.status === "verified" && (f.accepted !== f.planned || r.actualEnd !== r.plannedEnd)) ||
      f.accepted !== r.executedTicks ||
      this.tick !== f.tick + Math.floor((f.phase + r.executedTicks) / 2)
    )
      throw Error("Flight/resident boundary mismatch");
    this.append({
      kind: "flight-end",
      tick: this.tick,
      missionId: r.id,
      flightDigest: r.actualEnd,
      residentHash: this.hash,
    });
    this.inFlight = null;
  }
  serialize(): ResidentJournal {
    this.requireHealthy();
    if (this.inFlight) throw Error("Stop flight before saving joint journal");
    if (!residentPin) throw Error("Resident source unavailable");
    return {
      schema: "warpfield.atlas.resident-replay/v1",
      packageId: atlasPin.packageId,
      residentSha256: residentPin.sha256,
      baseFlights: this.baseFlights,
      tick: this.tick,
      hash: this.hash,
      events: structuredClone(this.events),
    };
  }
  /** Reconstruct independently from the pinned original world genesis. All
   * calls and flight boundaries must match exact source state. The saved
   * receipt is an integrity/replay check, not an authenticated user record. */
  restore(raw: unknown, flights: MissionReceipt[]) {
    this.requireHealthy();
    if (this.tick !== 0 || this.hash !== this.genesis || this.events.length || this.inFlight)
      throw Error("Restore requires a fresh resident timeline");
    const a = raw as ResidentJournal;
    if (
      !a ||
      a.schema !== "warpfield.atlas.resident-replay/v1" ||
      a.packageId !== atlasPin.packageId ||
      a.residentSha256 !== residentPin?.sha256 ||
      !int(a.baseFlights, 0, flights.length) ||
      !int(a.tick, 0, MAX_TICK) ||
      !isHash(a.hash) ||
      !Array.isArray(a.events) ||
      a.events.length > MAX_EVENTS
    )
      throw Error("Invalid resident journal identity");
    this.baseFlights = a.baseFlights;
    let fi = a.baseFlights;
    for (const e of a.events) {
      if (!e || !int(e.tick, this.tick, a.tick)) throw Error("Invalid resident event tick");
      const r = flights[fi];
      if (e.kind === "call") {
        if (
          this.inFlight ||
          typeof e.poiId !== "string" ||
          !int(e.agent, 1, 1_000_000) ||
          !isHash(e.before) ||
          !isHash(e.after)
        )
          throw Error("Invalid resident command record");
        this.advance(e.tick - this.tick);
        if (this.hash !== e.before) throw Error("Resident command start hash mismatch");
        const survey = e.survey
          ? flights
              .slice(0, fi)
              .find((r) => r.id === e.survey!.missionId && r.actualEnd === e.survey!.flightDigest)
          : undefined;
        if (e.survey && !survey) throw Error("Ground task references unverified survey");
        this.call(e.agent, e.poiId, survey);
        if (this.hash !== e.after) throw Error("Resident command end hash mismatch");
      } else if (e.kind === "flight-start") {
        if (
          this.inFlight ||
          !r ||
          r.id !== e.missionId ||
          r.start !== e.flightDigest ||
          !isHash(e.residentHash)
        )
          throw Error("Invalid joint start boundary");
        this.advance(e.tick - this.tick);
        if (this.hash !== e.residentHash) throw Error("Joint start resident hash mismatch");
        this.startFlight({ id: r.id, start: r.start, ticks: r.plannedTicks });
      } else if (e.kind === "flight-end") {
        if (
          !this.inFlight ||
          !r ||
          r.id !== e.missionId ||
          r.actualEnd !== e.flightDigest ||
          !isHash(e.residentHash)
        )
          throw Error("Invalid joint end boundary");
        let remain = r.executedTicks;
        while (remain > 0) {
          const n = Math.min(120, remain);
          this.flightTicks(n);
          remain -= n;
        }
        if (
          this.tick !== e.tick ||
          this.hash !== e.residentHash ||
          r.observedResidentTick !== e.tick ||
          r.observedResidentHash !== e.residentHash
        )
          throw Error("Joint end resident hash mismatch");
        this.endFlight(r);
        fi++;
      } else throw Error("Unknown resident event");
      const actual = this.events.at(-1);
      if (JSON.stringify(actual) !== JSON.stringify(e))
        throw Error("Resident event replay mismatch");
    }
    if (this.inFlight || fi !== flights.length) throw Error("Missing joint flight boundaries");
    this.advance(a.tick - this.tick);
    if (this.hash !== a.hash) throw Error("Resident final hash mismatch");
    return this.history();
  }
}
