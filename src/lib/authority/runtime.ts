export type AuthorityPose = {
  protocol: "warpfield.authority.v2";
  tick: number;
  digest: string;
  position: [number, number, number];
  velocity: [number, number, number];
  heading: number;
  pitch: number;
  boost: boolean;
};
export type MotionAuthority = {
  startTick: number;
  startDigest: string;
  endTick?: number;
  endDigest?: string;
  endPosition?: [number, number, number];
};
type Abi = {
  wf_init(): number;
  wf_step(yaw: number, pitch: number, speed: number, boost: number): number;
  wf_get(field: number): bigint;
  wf_scale(): number;
};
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
    const tuple = (n: number): [number, number, number] => [get(n), get(n + 1), get(n + 2)];
    return {
      protocol: "warpfield.authority.v2",
      tick: get(0),
      position: tuple(1),
      velocity: tuple(4),
      heading: (get(7) * Math.PI * 2) / 1e6,
      pitch: (get(8) * Math.PI * 2) / 1e6,
      boost: get(9) === 1,
      digest: BigInt.asUintN(64, this.abi.wf_get(10)).toString(16).padStart(16, "0"),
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
}
