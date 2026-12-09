export function equalStateBytes(a: Uint8Array, b: Uint8Array): boolean;
export type ResidentRoot = { bytes: Uint8Array; tick: number; hash: string };
export type ResidentEvent =
  | { kind: "ticks"; count: number }
  | { kind: "call"; agent: number; x: number; z: number }
  | { kind: "weather"; weather: "clear" | "rain" };
export type ResidentStep = {
  receipt: {
    kind: ResidentEvent["kind"];
    code: number | null;
    refused: boolean;
    reason: string | null;
    tick: number;
    hash: string;
  };
  bytes: Uint8Array;
};
export type ResidentWork = {
  ticks: number;
  commands: number;
  restores: number;
  cacheHits: number;
  reusedTicks: number;
  reusedCommands: number;
  reset: boolean;
  stateJoins: number;
  rootReused: boolean;
};
export type ResidentSource = {
  wasm: Uint8Array;
  worldText: string;
  grid: Uint8Array;
  seed: number;
  expected: { wasm: string; grid: string; world: string };
  componentMode?: 0 | 4;
};
export type ResidentResult = { trace: ResidentStep[]; completed: boolean };
export type VerificationWork = {
  freshTicks: number;
  reusedTicks: number;
  freshCommands: number;
  reusedCommands: number;
  checked: number;
  reusedEdges: number;
  restores: number;
};
export class ResidentReplayVerifier {
  verify(
    root: ResidentRoot,
    branches: ResidentEvent[][],
    results: ResidentResult[],
  ): VerificationWork;
  clear(): void;
  get size(): { records: number; bytes: number; faulted: boolean };
}
export type PreparedResidentSource = Readonly<{
  instantiate(): Promise<import("../../../vendor/omnigenesis/runtime/bridge.js").ResidentSim>;
  create(limit?: number, byteLimit?: number, mode?: "prefix" | "state"): Promise<ResidentDag>;
  createVerifier(limit?: number, byteLimit?: number): Promise<ResidentReplayVerifier>;
}>;
export class ResidentDag {
  static prepare(source: ResidentSource): Promise<PreparedResidentSource>;
  static createVerifier(
    source: ResidentSource,
    limit?: number,
    byteLimit?: number,
  ): Promise<ResidentReplayVerifier>;
  static create(
    source: {
      wasm: Uint8Array;
      worldText: string;
      grid: Uint8Array;
      seed: number;
      expected: { wasm: string; grid: string; world: string };
      componentMode?: 0 | 4;
    },
    limit?: number,
    byteLimit?: number,
    mode?: "prefix" | "state",
  ): Promise<ResidentDag>;
  evaluate(
    root: ResidentRoot,
    branches: ResidentEvent[][],
  ): { results: { trace: ResidentStep[]; completed: boolean }[]; work: ResidentWork };
  finishCalibration(): void;
  get componentStats(): { pathsFresh: number; pathsReused: number };
  genesis(): ResidentRoot;
  clear(): void;
  get size(): { nodes: number; bytes: number; faulted: boolean };
}
