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
    )
      throw Error("Rust authority rejected flight command");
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
