import type { AuthorityPose } from "./runtime.ts";
import type { SceneConfig, MissionOp, ProgramEvidence } from "../world/program.ts";

export type Triple = [number, number, number];
export type RawLeg = {
  yaw: number;
  pitch: number;
  speed: number;
  boost: boolean;
  ticks: number;
  mood: "amber" | "ice" | "violet";
};
export type PreviewSpec =
  | { kind: "controls"; legs: RawLeg[] }
  | { kind: "goal"; target: Triple }
  | { kind: "program"; scene: SceneConfig; ops: MissionOp[] };
export type PreviewTicket = {
  id: string;
  spec: PreviewSpec;
  start: AuthorityPose;
  endDigest: string;
  endFields: number[];
  points: Triple[];
  ticks: number;
  goal?: { index: number; work: number; lowerBound: number };
  milliseconds: number;
  program?: ProgramEvidence;
};
export type ExactMissionReceipt = {
  status: "completed" | "interrupted" | "diverged";
  id: string;
  startDigest: string;
  expectedDigest: string;
  actualDigest: string;
  ticks: number;
  reason?: string;
};
export function decodeLegs(actions: number[], kind: "nav" | "mission"): RawLeg[] {
  const count = kind === "mission" ? 2 : 1,
    base = count === 2 ? 1 : 0;
  if (
    !actions.every(Number.isSafeInteger) ||
    actions.length !== base + count * 7 ||
    (base && actions[0] !== 291)
  )
    throw Error("Invalid typed plan");
  const offsets = [260, 262, 265, 268, 271, 274, 276],
    cards = [2, 3, 3, 3, 3, 2, 4];
  return Array.from({ length: count }, (_, i) => {
    const v = actions.slice(base + i * 7, base + i * 7 + 7).map((a, j) => a - offsets[j]);
    if (v.some((a, j) => a < 0 || a >= cards[j]) || v[0] !== 0)
      throw Error("Plan requests clarification or contains invalid controls");
    return {
      yaw: (v[1] - 1) * 512,
      pitch: (v[2] - 1) * 384,
      mood: (["amber", "ice", "violet"] as const)[v[3]],
      speed: [1024, 4096, 8192][v[4]],
      boost: Boolean(v[5]),
      ticks: [60, 120, 240, 480][v[6]],
    };
  });
}
