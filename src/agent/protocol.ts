import type { AuthorityPose, MotionAuthority } from "../lib/authority/runtime.ts";
export const PROTOCOL = "warpfield.agent.v1";
export const PROTOCOL_V2 = "warpfield.agent.v2";

export type AgentCommand =
  | { op: "pose" }
  | { op: "steer"; x: number; y: number; seconds: number; wait: boolean }
  | { op: "release" }
  | { op: "cruise"; value: number }
  | { op: "boost"; on: boolean }
  | { op: "mute"; on: boolean }
  | { op: "chart" }
  | { op: "clear-chart" }
  | { op: "clearance"; wish: string; speak: boolean }
  | { op: "log"; speak: boolean };

export type AgentPose = {
  heading: number;
  pitch: number;
  warp: number;
  cruise: number;
  boost: boolean;
  muted: boolean;
  mood: "amber" | "ice" | "violet";
  authority?: AuthorityPose;
};

export type AgentMotionReceipt = {
  id: string;
  status: "scheduled" | "completed" | "interrupted" | "released" | "superseded" | "disposed";
  x: number;
  y: number;
  durationSeconds: number;
  startedAtSeconds: number;
  endedAtSeconds: number | null;
  reason?: string;
  authority?: MotionAuthority;
};

export type AgentResult = {
  ok: boolean;
  error?: string;
  protocol: typeof PROTOCOL;
  pose?: AgentPose;
  motion?: AgentMotionReceipt;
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
  modelEvidence?: {
    model: string;
    backend: "browser-cpu" | "deterministic-fallback";
    confidence?: number;
    reason?: string;
  };
};

export type AgentEnvelope = {
  protocol: typeof PROTOCOL_V2;
  requestId: string;
  command: AgentCommand;
};

export type AgentBudgetReceipt = {
  charged: number;
  used: number;
  limit: number;
  windowMs: number;
  resetsAt: string | null;
};

export type AgentReceipt = {
  protocol: typeof PROTOCOL_V2;
  requestId: string;
  origin: string;
  status: "completed" | "rejected";
  replayed: boolean;
  acceptedAt: string;
  completedAt: string;
  command?: AgentCommand;
  result: AgentResult;
  budget: AgentBudgetReceipt;
};

export const AGENT_DESCRIPTOR = {
  protocols: [PROTOCOL_V2, PROTOCOL] as const,
  entry: "/",
  direct: {
    ready: "window.warpfield.ready()",
    legacy: "window.warpfield.execute(command)",
    receipt: "window.warpfield.executeV2(envelope)",
  },
  message: {
    legacy: "warpfield.agent",
    receipt: "warpfield.agent.v2",
    result: "warpfield.agent.v2.result",
  },
  neuralModel: {
    version: "warpfield-neural-v2",
    offline: true,
    fallback: "deterministic-local",
    inference: "browser-cpu",
  },
  spend: {
    clearance: "Local navigation; zero model units",
    log: "Local navigation; zero model units",
  },
  authority:
    "Rust/WASM fixed-tick single-ship authority drives browser flight; presentation consumes accepted pose and displacement.",
} as const;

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

export type ParseError = { error: string };

type ParseOptions = {
  strict?: boolean;
  defaultSpeak?: boolean;
};

function decodeJson(input: unknown, noun: string): unknown | ParseError {
  if (typeof input !== "string") return input;
  try {
    return JSON.parse(input) as unknown;
  } catch {
    return { error: `${noun} was not JSON.` };
  }
}

function numberField(
  record: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  fallback: number,
  strict: boolean,
  required = false,
): number | ParseError {
  const raw = record[key];
  if (raw === undefined || raw === null || raw === "") {
    if (strict && required) return { error: `${key} is required.` };
    return fallback;
  }
  if (strict && typeof raw !== "number") return { error: `${key} must be a number.` };
  const value = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(value)) return strict ? { error: `${key} must be finite.` } : fallback;
  return Math.min(max, Math.max(min, value));
}

function booleanField(
  record: Record<string, unknown>,
  key: string,
  fallback: boolean,
  strict: boolean,
  required = false,
): boolean | ParseError {
  const raw = record[key];
  if (raw === undefined) {
    if (strict && required) return { error: `${key} is required.` };
    return fallback;
  }
  if (typeof raw === "boolean") return raw;
  if (strict) return { error: `${key} must be a boolean.` };
  if (raw === "true" || raw === 1) return true;
  if (raw === "false" || raw === 0) return false;
  return fallback;
}

function failed(value: unknown): value is ParseError {
  return Boolean(value && typeof value === "object" && "error" in value);
}

export function parseCommand(
  input: unknown,
  options: ParseOptions = {},
): AgentCommand | ParseError {
  const decoded = decodeJson(input, "Command");
  if (failed(decoded)) return decoded;
  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
    return { error: "Command must be an object." };
  }
  const record = decoded as Record<string, unknown>;
  const op = String(record.op ?? "");
  if (!OPS.has(op)) return { error: `Unknown op "${op}".` };
  const strict = options.strict === true;

  if (op === "steer") {
    const x = numberField(record, "x", -1, 1, 0, strict, true);
    const y = numberField(record, "y", -1, 1, 0, strict, true);
    const seconds = numberField(record, "seconds", 0.2, 30, 8, strict);
    const wait = booleanField(record, "wait", false, strict);
    if (failed(x) || failed(y) || failed(seconds) || failed(wait)) {
      return (failed(x) ? x : failed(y) ? y : failed(seconds) ? seconds : wait) as ParseError;
    }
    return { op, x, y, seconds, wait };
  }
  if (op === "cruise") {
    const value = numberField(record, "value", 0, 1, 0.62, strict, true);
    return failed(value) ? value : { op, value };
  }
  if (op === "boost" || op === "mute") {
    const on = booleanField(record, "on", true, strict, true);
    return failed(on) ? on : { op, on };
  }
  if (op === "clearance") {
    if (strict && record.wish !== undefined && typeof record.wish !== "string") {
      return { error: "wish must be a string." };
    }
    const speak = booleanField(record, "speak", options.defaultSpeak ?? false, strict);
    if (failed(speak)) return speak;
    return {
      op,
      wish: String(record.wish ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 140),
      speak,
    };
  }
  if (op === "log") {
    const speak = booleanField(record, "speak", options.defaultSpeak ?? false, strict);
    return failed(speak) ? speak : { op, speak };
  }
  return { op } as AgentCommand;
}

export function parseEnvelope(input: unknown): AgentEnvelope | ParseError {
  const decoded = decodeJson(input, "Envelope");
  if (failed(decoded)) return decoded;
  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
    return { error: "Envelope must be an object." };
  }
  const record = decoded as Record<string, unknown>;
  if (record.protocol !== PROTOCOL_V2) return { error: `protocol must be ${PROTOCOL_V2}.` };
  if (
    typeof record.requestId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(record.requestId)
  ) {
    return { error: "requestId must be 1 to 80 URL-safe characters." };
  }
  const command = parseCommand(record.command, { strict: true, defaultSpeak: false });
  if (failed(command)) return command;
  return { protocol: PROTOCOL_V2, requestId: record.requestId, command };
}

declare global {
  interface Window {
    warpfield?: {
      protocol: typeof PROTOCOL;
      protocols: typeof AGENT_DESCRIPTOR.protocols;
      ready: () => boolean;
      execute: (command: unknown) => Promise<AgentResult>;
      executeV2: (envelope: unknown) => Promise<AgentReceipt>;
      describe: () => typeof AGENT_DESCRIPTOR;
    };
  }
}
