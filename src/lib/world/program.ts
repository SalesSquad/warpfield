import type { Triple, ExactMissionReceipt, PreviewTicket } from "../authority/preview-types.ts";

export const DESTINATIONS = [
  { id: 0, key: "home", name: "Home Beacon" },
  { id: 1, key: "aurora", name: "Aurora Station" },
  { id: 2, key: "ember", name: "Ember Observatory" },
  { id: 3, key: "frost", name: "Frost Gate" },
  { id: 4, key: "silver", name: "Silver Gate" },
] as const;
export type SceneConfig = { schema: "warpfield.scene.v1"; seed: number; origin: Triple };
export type SceneObject = {
  id: number;
  kind: "beacon" | "station" | "gate" | "asteroid" | "moving-asteroid";
  name: string;
  position: Triple;
  radius: number;
};
export type SceneView = { config: SceneConfig; objects: SceneObject[]; tick: number };
export type WorldSnapshot = {
  schema: "warpfield.world.snapshot.v1";
  scene: SceneConfig;
  digest: string;
  bytes: string;
};
export type MissionOp =
  | { op: "navigate"; destination: number }
  | { op: "avoid"; clearance: number }
  | { op: "maintain"; altitude: number; ticks: number }
  | { op: "optimize"; objective: "time" | "effort" }
  | { op: "wait"; ticks: number }
  | { op: "return" }
  | { op: "transit"; gate: 3 | 4 };
export type ProgramEvidence = {
  work: number;
  effort: number;
  runs: number;
  compiledTicks: number;
  detours: number;
  visits: number[];
  clearance: number;
};
export const SCENE_KEY = "warpfield-world-v1";
const SKILL_KEY = "warpfield-skills-v1";
export const DEFAULT_PROGRAM = "AVOID 2\nOPTIMIZE time\nNAVIGATE aurora\nWAIT 1\nRETURN";
export function validScene(v: unknown): v is SceneConfig {
  if (!v || typeof v !== "object") return false;
  const s = v as SceneConfig;
  return (
    s.schema === "warpfield.scene.v1" &&
    Number.isInteger(s.seed) &&
    s.seed >= 0 &&
    s.seed <= 0xffffffff &&
    Array.isArray(s.origin) &&
    s.origin.length === 3 &&
    s.origin.every((n) => Number.isSafeInteger(n) && Math.abs(n) <= 1e12 - 2e6)
  );
}
export function sceneIdentity(a: SceneConfig, b: SceneConfig) {
  return a.seed === b.seed && a.origin.every((v, i) => v === b.origin[i]);
}
function integer(v: number, lo: number, hi: number, label: string) {
  if (!Number.isSafeInteger(v) || v < lo || v > hi) throw Error("Invalid " + label);
  return v;
}
function exactNumber(s: string, lo: number, hi: number, label: string) {
  if (!/^-?\d+(?:\.\d+)?$/.test(s)) throw Error("Invalid " + label);
  const n = Number(s);
  if (!Number.isFinite(n) || n < lo || n > hi) throw Error("Invalid " + label);
  return n;
}
export function destination(s: string) {
  const d = DESTINATIONS.find((d) => d.key === s.toLowerCase());
  if (!d) throw Error("Unknown destination " + s);
  return d.id;
}
export function validateProgram(ops: MissionOp[]): MissionOp[] {
  if (!Array.isArray(ops) || ops.length === 0 || ops.length > 16)
    throw Error("A mission needs 1–16 operations");
  let movement = false,
    margin = 1024;
  return ops.map((o) => {
    if (!o || typeof o !== "object") throw Error("Invalid operation");
    switch (o.op) {
      case "navigate":
        movement = true;
        return { op: o.op, destination: integer(o.destination, 0, 4, "destination") };
      case "avoid":
        if (movement) throw Error("AVOID must precede motion");
        margin = integer(o.clearance, margin, 32000, "clearance");
        return { op: o.op, clearance: margin };
      case "maintain":
        movement = true;
        return {
          op: o.op,
          altitude: integer(o.altitude, -500000, 500000, "altitude"),
          ticks: integer(o.ticks, 1, 480, "duration"),
        };
      case "optimize":
        if (o.objective !== "time" && o.objective !== "effort") throw Error("Invalid objective");
        return { op: o.op, objective: o.objective };
      case "wait":
        movement = true;
        return { op: o.op, ticks: integer(o.ticks, 1, 480, "duration") };
      case "return":
        movement = true;
        return { op: o.op };
      case "transit":
        movement = true;
        if (o.gate !== 3 && o.gate !== 4) throw Error("Unknown gate");
        return { op: o.op, gate: o.gate };
      default:
        throw Error("Unsupported operation");
    }
  });
}
export function parseProgram(text: string): MissionOp[] {
  if (typeof text !== "string" || text.length > 2048) throw Error("Mission text too long");
  const ops: MissionOp[] = text
    .split(/[\n;]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((line) => {
      const [verb, ...args] = line.split(/\s+/),
        v = verb.toUpperCase();
      if (v === "NAVIGATE" && args.length === 1)
        return { op: "navigate", destination: destination(args[0]) };
      if (v === "AVOID" && args.length === 1)
        return {
          op: "avoid",
          clearance: Math.round(exactNumber(args[0], 1, 31.25, "clearance") * 1024),
        };
      if (v === "MAINTAIN" && args.length === 2)
        return {
          op: "maintain",
          altitude: Math.round(exactNumber(args[0], -488.28125, 488.28125, "altitude") * 1024),
          ticks: Math.round(exactNumber(args[1], 1 / 60, 8, "duration") * 60),
        };
      if (v === "OPTIMIZE" && args.length === 1 && (args[0] === "time" || args[0] === "effort"))
        return { op: "optimize", objective: args[0] };
      if (v === "WAIT" && args.length === 1)
        return { op: "wait", ticks: Math.round(exactNumber(args[0], 1 / 60, 8, "duration") * 60) };
      if (v === "RETURN" && args.length === 0) return { op: "return" };
      if (v === "TRANSIT" && args.length === 1) {
        const gate = destination(args[0]);
        if (gate === 3 || gate === 4) return { op: "transit", gate };
      }
      throw Error("Invalid operation: " + line);
    });
  return validateProgram(ops);
}
export function formatProgram(ops: MissionOp[]): string {
  return validateProgram(ops)
    .map((o) => {
      switch (o.op) {
        case "navigate":
          return "NAVIGATE " + DESTINATIONS[o.destination].key;
        case "avoid":
          return "AVOID " + o.clearance / 1024;
        case "maintain":
          return "MAINTAIN " + o.altitude / 1024 + " " + o.ticks / 60;
        case "optimize":
          return "OPTIMIZE " + o.objective;
        case "wait":
          return "WAIT " + o.ticks / 60;
        case "return":
          return "RETURN";
        case "transit":
          return "TRANSIT " + DESTINATIONS[o.gate].key;
      }
    })
    .join("\n");
}
export function opArgs(o: MissionOp): [number, bigint, bigint] {
  switch (o.op) {
    case "navigate":
      return [0, BigInt(o.destination), 0n];
    case "avoid":
      return [1, BigInt(o.clearance), 0n];
    case "maintain":
      return [2, BigInt(o.altitude), BigInt(o.ticks)];
    case "optimize":
      return [3, o.objective === "effort" ? 1n : 0n, 0n];
    case "wait":
      return [4, BigInt(o.ticks), 0n];
    case "return":
      return [5, 0n, 0n];
    case "transit":
      return [6, BigInt(o.gate), 0n];
  }
}
export function loadWorld(): WorldSnapshot | null {
  try {
    const raw = localStorage.getItem(SCENE_KEY);
    if (!raw || raw.length > 16000) return null;
    const s = JSON.parse(raw) as WorldSnapshot;
    return s.schema === "warpfield.world.snapshot.v1" &&
      validScene(s.scene) &&
      typeof s.bytes === "string" &&
      s.bytes.length <= 6000 &&
      /^[0-9a-f]{16}$/.test(s.digest)
      ? s
      : null;
  } catch {
    return null;
  }
}
export function saveWorld(s: WorldSnapshot | null) {
  try {
    if (s) localStorage.setItem(SCENE_KEY, JSON.stringify(s));
    else localStorage.removeItem(SCENE_KEY);
  } catch {
    /* storage unavailable */
  }
}
export type Skill = {
  name: string;
  ops: MissionOp[];
  verifiedDigest: string;
  sourceSeed: number;
  uses: number;
};
export function loadSkills(): Skill[] {
  try {
    const raw = localStorage.getItem(SKILL_KEY);
    if (!raw || raw.length > 65000) return [];
    const a = JSON.parse(raw) as Skill[];
    return a
      .slice(0, 32)
      .filter(
        (s) =>
          typeof s.name === "string" &&
          s.name.length > 0 &&
          s.name.length <= 60 &&
          /^[0-9a-f]{16}$/.test(s.verifiedDigest) &&
          Number.isSafeInteger(s.uses) &&
          s.uses > 0 &&
          Number.isInteger(s.sourceSeed),
      )
      .map((s) => ({ ...s, ops: validateProgram(s.ops) }));
  } catch {
    return [];
  }
}
export function retainSkill(name: string, ticket: PreviewTicket, receipt: ExactMissionReceipt) {
  name = name.trim().slice(0, 60);
  if (
    !name ||
    ticket.spec.kind !== "program" ||
    receipt.status !== "completed" ||
    receipt.id !== ticket.id ||
    receipt.startDigest !== ticket.start.digest ||
    receipt.expectedDigest !== ticket.endDigest ||
    receipt.actualDigest !== ticket.endDigest ||
    receipt.ticks !== ticket.ticks
  )
    throw Error("Only exact verified missions become reusable skills");
  const ops = validateProgram(ticket.spec.ops),
    prev = loadSkills();
  const old = prev.find((s) => s.name === name && JSON.stringify(s.ops) === JSON.stringify(ops));
  const next: Skill = {
    name,
    ops,
    verifiedDigest: receipt.actualDigest,
    sourceSeed: ticket.spec.scene.seed,
    uses: (old?.uses ?? 0) + 1,
  };
  try {
    localStorage.setItem(
      SKILL_KEY,
      JSON.stringify([next, ...prev.filter((s) => s.name !== name)].slice(0, 32)),
    );
  } catch {
    /* local storage unavailable */
  }
  return next;
}
