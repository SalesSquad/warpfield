import type { ResidentSim, WorldPackage } from "../bridge.js";
export function createWasmSim(
  pkg: Pick<WorldPackage, "world" | "worldText" | "gridBytes">,
  opts: { verifiedBytes: ArrayBuffer; seed: number; componentMode?: 0 | 4 },
): Promise<ResidentSim>;

/** Caller verifies bytes; instances never share WASM memory. */
export function prepareVerifiedWasmSim(
  bytes: ArrayBuffer,
): Promise<
  (
    pkg: Pick<WorldPackage, "world" | "worldText" | "gridBytes">,
    opts: { seed: number; componentMode?: 0 | 4 },
  ) => Promise<ResidentSim>
>;
