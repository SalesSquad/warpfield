import {
  DESTINATIONS,
  validScene,
  sceneIdentity,
  validateProgram,
  opArgs,
  type SceneConfig,
  type SceneView,
  type WorldSnapshot,
  type SceneObject,
} from "../world/program.ts";
import type { PreviewSpec, PreviewTicket, RawLeg, Triple } from "./preview-types.ts";

export type AuthorityPose = {
  protocol: "warpfield.authority.v2";
  tick: number;
  digest: string;
  position: Triple;
  velocity: Triple;
  heading: number;
  pitch: number;
  boost: boolean;
};
export type MotionAuthority = {
  startTick: number;
  startDigest: string;
  endTick?: number;
  endDigest?: string;
  endPosition?: Triple;
};
type Abi = {
  wf_init(): number;
  wf_last_collision(): number;
  wf_scene_install(seed: number, x: bigint, y: bigint, z: bigint): number;
  wf_scene_clear(): number;
  wf_scene_count(): number;
  wf_scene_get(i: number, f: number): bigint;
  wf_program_begin(): number;
  wf_program_op(code: number, a: bigint, b: bigint): number;
  wf_program_finalize(): number;
  wf_program_get(f: number): bigint;
  wf_program_point(i: number, f: number): bigint;
  wf_program_visit(i: number): bigint;
  wf_program_commit(start: bigint, end: bigint): number;
  wf_program_step(): number;
  wf_program_cancel(): void;
  wf_snapshot_begin(): number;
  wf_snapshot_byte(i: number): number;
  wf_restore_begin(n: number): number;
  wf_restore_byte(i: number, v: number): number;
  wf_restore_finish(digest: bigint): number;
  wf_step(yaw: number, pitch: number, speed: number, boost: number): number;
  wf_get(field: number): bigint;
  wf_scale(): number;
  wf_preview_begin(): number;
  wf_preview_step_n(yaw: number, pitch: number, speed: number, boost: number, n: number): number;
  wf_preview_get(field: number): bigint;
  wf_fork_begin(): number;
  wf_fork_step_n(yaw: number, pitch: number, speed: number, boost: number, n: number): number;
  wf_fork_get(field: number): bigint;
  wf_clear_branches(): void;
  wf_goal_plan(x: bigint, y: bigint, z: bigint, incumbent: number): number;
  wf_goal_get(field: number): bigint;
  wf_goal_step(x: bigint, y: bigint, z: bigint, index: number): number;
  wf_fork_goal_n(x: bigint, y: bigint, z: bigint, index: number, n: number): number;
};
const hex = (v: bigint) => BigInt.asUintN(64, v).toString(16).padStart(16, "0");
const target = (v: Triple): [bigint, bigint, bigint] => {
  if (v.length !== 3 || !v.every((x) => Number.isSafeInteger(x) && Math.abs(x) <= 1e12))
    throw Error("Invalid target");
  return [BigInt(v[0]), BigInt(v[1]), BigInt(v[2])];
};
function checkLeg(c: RawLeg) {
  if (
    ![c.yaw, c.pitch, c.speed, c.ticks].every(Number.isSafeInteger) ||
    Math.abs(c.yaw) > 4096 ||
    Math.abs(c.pitch) > 4096 ||
    c.speed < 0 ||
    c.speed > 8192 ||
    c.ticks < 1 ||
    c.ticks > 480 ||
    typeof c.boost !== "boolean" ||
    !["amber", "ice", "violet"].includes(c.mood)
  )
    throw Error("Invalid raw control leg");
}
export class FlightAuthority {
  private readonly abi: Abi;
  private sceneConfig: SceneConfig | null = null;
  constructor(instance: WebAssembly.Instance) {
    this.abi = instance.exports as unknown as Abi;
    if (this.abi.wf_init() !== 1 || this.abi.wf_scale() !== 1024)
      throw Error("Rust flight authority failed to initialize");
  }
  static async load(url: string): Promise<FlightAuthority> {
    const response = await fetch(url);
    if (!response.ok) throw Error("Rust flight authority asset unavailable");
    const result = await WebAssembly.instantiate(await response.arrayBuffer(), {});
    return new FlightAuthority(result.instance);
  }
  installScene(config: SceneConfig | null): SceneView | null {
    this.cancelProgram();
    if (config === null) {
      if (this.abi.wf_scene_clear() !== 1) throw Error("Scene cannot be cleared");
      this.sceneConfig = null;
      return null;
    }
    if (
      !validScene(config) ||
      this.abi.wf_scene_install(config.seed, ...target(config.origin)) !== 1
    )
      throw Error("Scene cannot be installed at this position");
    this.sceneConfig = structuredClone(config);
    return this.scene();
  }
  scene(): SceneView | null {
    if (!this.sceneConfig) return null;
    const objects: SceneObject[] = Array.from({ length: this.abi.wf_scene_count() }, (_, i) => {
      const get = (f: number) => Number(this.abi.wf_scene_get(i, f));
      const kinds = ["beacon", "station", "gate", "asteroid", "moving-asteroid"] as const;
      const kind = kinds[get(0)];
      if (!kind) throw Error("Invalid scene object");
      return {
        id: i,
        kind,
        name: DESTINATIONS[i]?.name ?? "Asteroid " + (i - 4),
        position: [get(1), get(2), get(3)],
        radius: get(4),
      };
    });
    return { config: structuredClone(this.sceneConfig), objects, tick: this.pose().tick };
  }
  saveSnapshot(): WorldSnapshot | null {
    if (!this.sceneConfig) return null;
    const n = this.abi.wf_snapshot_begin();
    if (n < 1 || n > 4096) throw Error("Snapshot bound");
    const bytes = Uint8Array.from({ length: n }, (_, i) => this.abi.wf_snapshot_byte(i));
    return {
      schema: "warpfield.world.snapshot.v1",
      scene: structuredClone(this.sceneConfig),
      digest: this.pose().digest,
      bytes: btoa(String.fromCharCode(...bytes)),
    };
  }
  restoreSnapshot(s: WorldSnapshot): boolean {
    try {
      if (!validScene(s.scene) || !/^[0-9a-f]{16}$/.test(s.digest) || s.bytes.length > 6000)
        throw Error("Snapshot metadata");
      const bytes = atob(s.bytes);
      if (this.abi.wf_restore_begin(bytes.length) !== 1) throw Error("Snapshot bound");
      for (let i = 0; i < bytes.length; i++)
        if (this.abi.wf_restore_byte(i, bytes.charCodeAt(i)) !== 1)
          throw Error("Snapshot transfer");
      if (this.abi.wf_restore_finish(BigInt.asIntN(64, BigInt("0x" + s.digest))) !== 1)
        throw Error("Snapshot digest");
      this.installScene(s.scene);
      return true;
    } catch {
      this.abi.wf_init();
      this.sceneConfig = null;
      return false;
    }
  }
  cancelProgram() {
    this.abi.wf_program_cancel();
  }
  commitProgram(ticket: PreviewTicket) {
    if (
      ticket.spec.kind !== "program" ||
      !this.sceneConfig ||
      !sceneIdentity(ticket.spec.scene, this.sceneConfig) ||
      this.abi.wf_program_commit(
        BigInt.asIntN(64, BigInt("0x" + ticket.start.digest)),
        BigInt.asIntN(64, BigInt("0x" + ticket.endDigest)),
      ) !== 1
    )
      throw Error("World program is stale or rejected");
  }
  stepProgram(): AuthorityPose {
    if (this.abi.wf_program_step() !== 1) throw Error("World program rejected or diverged");
    return this.pose();
  }
  private programPreview(
    id: string,
    spec: Extract<PreviewSpec, { kind: "program" }>,
  ): PreviewTicket {
    if (!this.sceneConfig || !sceneIdentity(this.sceneConfig, spec.scene))
      throw Error("World revision changed");
    const now = performance.now(),
      a = this.abi,
      start = this.pose(),
      ops = validateProgram(spec.ops);
    try {
      if (a.wf_program_begin() !== 1) throw Error("World program unavailable");
      for (let i = 0; i < ops.length; i++)
        if (a.wf_program_op(...opArgs(ops[i])) !== 1)
          throw Error("No verified route for operation " + (i + 1) + " (" + ops[i].op + ")");
      if (a.wf_program_finalize() !== 1)
        throw Error("Independent authority replay rejected the program");
      if (this.pose().digest !== start.digest)
        throw Error("Program preview mutated live authority");
      const get = (f: number) => Number(a.wf_program_get(f));
      const points: Triple[] = Array.from(
        { length: get(3) },
        (_, i) => [0, 1, 2].map((f) => Number(a.wf_program_point(i, f))) as Triple,
      );
      return {
        id,
        spec: { kind: "program", scene: structuredClone(spec.scene), ops },
        start,
        endDigest: hex(a.wf_program_get(2)),
        endFields: Array.from({ length: 10 }, (_, i) => get(i + 10)),
        points,
        ticks: get(0),
        program: {
          work: get(1),
          effort: get(4),
          runs: get(5),
          compiledTicks: get(6),
          detours: get(7),
          visits: Array.from({ length: get(8) }, (_, i) => Number(a.wf_program_visit(i))),
          clearance: get(21),
        },
        milliseconds: performance.now() - now,
      };
    } catch (e) {
      this.cancelProgram();
      throw e;
    }
  }
  pose(): AuthorityPose {
    const get = (n: number) => Number(this.abi.wf_get(n));
    const tuple = (n: number): Triple => [get(n), get(n + 1), get(n + 2)];
    return {
      protocol: "warpfield.authority.v2",
      tick: get(0),
      position: tuple(1),
      velocity: tuple(4),
      heading: (get(7) * Math.PI * 2) / 1e6,
      pitch: (get(8) * Math.PI * 2) / 1e6,
      boost: get(9) === 1,
      digest: hex(this.abi.wf_get(10)),
    };
  }
  step(yaw: number, pitch: number, speed: number, boost: boolean): AuthorityPose {
    if (![yaw, pitch, speed].every(Number.isFinite)) throw Error("Nonfinite flight command");
    const turns = 1e6 / (Math.PI * 2);
    if (
      this.abi.wf_step(
        Math.round(yaw * turns),
        Math.round(pitch * turns),
        Math.round((speed * 1024) / 60),
        Number(boost),
      ) !== 1
    ) {
      if (this.abi.wf_last_collision() === 1) return this.pose();
      throw Error("Rust authority rejected flight command");
    }
    return this.pose();
  }
  stepRaw(c: RawLeg): AuthorityPose {
    checkLeg(c);
    if (this.abi.wf_step(c.yaw, c.pitch, c.speed, Number(c.boost)) !== 1)
      throw Error("Rust rejected raw control");
    return this.pose();
  }
  stepGoal(t: Triple, index: number): AuthorityPose {
    if (
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index >= 13 ||
      this.abi.wf_goal_step(...target(t), index) !== 1
    )
      throw Error("Rust rejected goal control");
    return this.pose();
  }
  preview(id: string, spec: PreviewSpec): PreviewTicket {
    this.cancelProgram();
    if (spec.kind === "program") return this.programPreview(id, spec);
    const now = performance.now(),
      a = this.abi,
      start = this.pose(),
      points: Triple[] = [[...start.position]];
    let ticks = 0,
      goal: PreviewTicket["goal"],
      endFields: number[];
    const forkFields = () => Array.from({ length: 10 }, (_, i) => Number(a.wf_fork_get(i)));
    const sample = () =>
      points.push([Number(a.wf_fork_get(1)), Number(a.wf_fork_get(2)), Number(a.wf_fork_get(3))]);
    try {
      if (a.wf_fork_begin() !== 1) throw Error("Fork unavailable");
      if (spec.kind === "controls") {
        if (spec.legs.length < 1 || spec.legs.length > 2 || a.wf_preview_begin() !== 1)
          throw Error("Preview unavailable");
        for (const leg of spec.legs) {
          checkLeg(leg);
          for (let offset = 0; offset < leg.ticks; offset += 20) {
            const n = Math.min(20, leg.ticks - offset),
              args = [leg.yaw, leg.pitch, leg.speed, Number(leg.boost), n] as const;
            if (a.wf_preview_step_n(...args) !== 1 || a.wf_fork_step_n(...args) !== 1)
              throw Error("Preview rejected");
            ticks += n;
            const f = forkFields();
            if (f.some((v, i) => v !== Number(a.wf_preview_get(i))))
              throw Error("Speculative path differs from full authority fork");
            sample();
          }
        }
        endFields = forkFields();
      } else {
        const t = target(spec.target);
        if (a.wf_goal_plan(...t, -1) !== 1)
          throw Error("No goal solution within the bounded controller family");
        goal = {
          index: Number(a.wf_goal_get(0)),
          work: Number(a.wf_goal_get(2)),
          lowerBound: Number(a.wf_goal_get(3)),
        };
        ticks = Number(a.wf_goal_get(1));
        for (let off = 0; off < ticks; off += 20) {
          if (a.wf_fork_goal_n(...t, goal.index, Math.min(20, ticks - off)) !== 1)
            throw Error("Goal fork rejected");
          sample();
        }
        endFields = forkFields();
        if (endFields.some((v, i) => v !== Number(a.wf_goal_get(10 + i))))
          throw Error("Goal plan differs from full authority fork");
      }
      if (this.pose().digest !== start.digest) throw Error("Speculation mutated live authority");
      return {
        id,
        spec: structuredClone(spec),
        start,
        endDigest: hex(a.wf_fork_get(10)),
        endFields,
        points,
        ticks,
        goal,
        milliseconds: performance.now() - now,
      };
    } finally {
      a.wf_clear_branches();
    }
  }
}
