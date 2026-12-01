export const PROTOCOL = "warpfield.agent.v1";

export type AgentCommand =
  | { op: "pose" }
  | { op: "steer"; x: number; y: number; seconds: number }
  | { op: "release" }
  | { op: "cruise"; value: number }
  | { op: "boost"; on: boolean }
  | { op: "mute"; on: boolean }
  | { op: "chart" }
  | { op: "clear-chart" }
  | { op: "clearance"; wish: string }
  | { op: "log" };

export type AgentPose = {
  heading: number;
  pitch: number;
  warp: number;
  cruise: number;
  boost: boolean;
  muted: boolean;
  mood: "amber" | "ice" | "violet";
};

export type AgentResult = {
  ok: boolean;
  error?: string;
  protocol: typeof PROTOCOL;
  pose?: AgentPose;
  chart?: {
    course: string;
    entry: string;
    x: number;
    y: number;
    count: number;
    places: { sector: string; mood: string; line: string }[];
    samples: { x: number; y: number; mood: string }[];
  };
  clearance?: { sector: string; line: string; mood: string };
  entry?: string;
};

const OPS = new Set([
  "pose",
  "steer",
  "release",
  "cruise",
  "boost",
  "mute",
  "chart",
  "clear-chart",
  "clearance",
  "log",
]);

function num(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function flag(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (value === "true" || value === 1) return true;
  if (value === "false" || value === 0) return false;
  return fallback;
}

export function parseCommand(input: unknown): AgentCommand | { error: string } {
  let body: unknown = input;
  if (typeof input === "string") {
    try {
      body = JSON.parse(input) as unknown;
    } catch {
      return { error: "Command was not JSON." };
    }
  }
  if (!body || typeof body !== "object") return { error: "Command must be an object." };
  const record = body as Record<string, unknown>;
  const op = String(record.op ?? "");
  if (!OPS.has(op)) return { error: `Unknown op "${op}".` };
  if (op === "steer") {
    return {
      op,
      x: num(record.x, -1, 1, 0),
      y: num(record.y, -1, 1, 0),
      seconds: num(record.seconds, 0.2, 30, 8),
    };
  }
  if (op === "cruise") return { op, value: num(record.value, 0, 1, 0.62) };
  if (op === "boost" || op === "mute") return { op, on: flag(record.on, true) };
  if (op === "clearance") return { op, wish: String(record.wish ?? "").slice(0, 140) };
  return { op } as AgentCommand;
}

declare global {
  interface Window {
    warpfield?: {
      protocol: typeof PROTOCOL;
      execute: (command: unknown) => Promise<AgentResult>;
    };
  }
}
