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
export class ResidentDag {
  static create(
    source: {
      wasm: Uint8Array;
      worldText: string;
      grid: Uint8Array;
      seed: number;
      expected: { wasm: string; grid: string; world: string };
    },
    limit?: number,
    byteLimit?: number,
    mode?: "prefix" | "state",
  ): Promise<ResidentDag>;
  evaluate(
    root: ResidentRoot,
    branches: ResidentEvent[][],
  ): { results: { trace: ResidentStep[]; completed: boolean }[]; work: ResidentWork };
  genesis(): ResidentRoot;
  clear(): void;
  get size(): { nodes: number; bytes: number; faulted: boolean };
}
