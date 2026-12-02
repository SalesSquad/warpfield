import type { ResidentSim, WorldPackage } from "../bridge.js";
export function createWasmSim(
  pkg: Pick<WorldPackage, "world" | "worldText" | "gridBytes">,
  opts: { verifiedBytes: ArrayBuffer; seed: number },
): Promise<ResidentSim>;
