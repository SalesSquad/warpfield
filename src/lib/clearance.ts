import { createServerFn } from "@tanstack/react-start";

type Mood = "amber" | "ice" | "violet";

export type ClearanceInput = {
  wish: string;
  warp: number;
  heading: number;
  requestId?: string;
  spoken?: boolean;
};

export type ClearanceOk = {
  ok: true;
  sector: string;
  line: string;
  steerX: number;
  steerY: number;
  mood: Mood;
  audioBase64: string | null;
};

export type LogInput = {
  places: { sector: string; mood: Mood; line: string }[];
  course: string;
  requestId?: string;
  spoken?: boolean;
};

export type LogOk = {
  ok: true;
  entry: string;
  audioBase64: string | null;
};

export type FlightResult = ClearanceOk | LogOk | { ok: false; error: string };

type MemoEntry = {
  fingerprint: string;
  expiresAt: number;
  promise: Promise<FlightResult>;
};

const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;
const MEMO_TTL_MS = 5 * 60_000;
const MAX_MEMO_ENTRIES = 128;
const SERVER_SPEND_LIMIT = 8;
const SERVER_SPEND_WINDOW_MS = 60_000;
const requestMemo = new Map<string, MemoEntry>();
const serverSpend: { at: number; units: number }[] = [];
let lastAt = 0;

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function asMood(v: unknown): Mood {
  return v === "ice" || v === "violet" ? v : "amber";
}

function asRequestId(value: unknown): string {
  const requestId = typeof value === "string" ? value.trim() : "";
  return REQUEST_ID.test(requestId) ? requestId : "";
}

function takeJson(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function gate(): string | null {
  const now = Date.now();
  if (now - lastAt < 2500) return "Give the channel a second.";
  lastAt = now;
  if (!process.env.XAI_API_KEY) return "Grok is not available right now.";
  return null;
}

function reserveServerSpend(units: number): string | null {
  const now = Date.now();
  const cutoff = now - SERVER_SPEND_WINDOW_MS;
  while (serverSpend[0] && serverSpend[0].at <= cutoff) serverSpend.shift();
  const used = serverSpend.reduce((total, event) => total + event.units, 0);
  if (used + units > SERVER_SPEND_LIMIT) {
    return "The model spend budget is full. Try again after the current minute window.";
  }
  serverSpend.push({ at: now, units });
  return null;
}

function pruneMemo(now: number): void {
  for (const [key, entry] of requestMemo) {
    if (entry.expiresAt <= now) requestMemo.delete(key);
  }
}

function memoized(
  kind: "clearance" | "log",
  requestId: string,
  fingerprint: string,
  run: () => Promise<FlightResult>,
): Promise<FlightResult> {
  if (!requestId) return run();
  const now = Date.now();
  pruneMemo(now);
  const key = `${kind}:${requestId}`;
  const existing = requestMemo.get(key);
  if (existing) {
    if (existing.fingerprint !== fingerprint) {
      return Promise.resolve({ ok: false, error: "Request id was reused with different input." });
    }
    return existing.promise;
  }
  if (requestMemo.size >= MAX_MEMO_ENTRIES) {
    return Promise.resolve({ ok: false, error: "The request ledger is full. Try again shortly." });
  }
  const promise = Promise.resolve().then(run);
  requestMemo.set(key, {
    fingerprint,
    expiresAt: now + MEMO_TTL_MS,
    promise,
  });
  return promise;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function complete(prompt: string): Promise<{ text: string } | { error: string }> {
  const apiKey = process.env.XAI_API_KEY;
  if (!apiKey) return { error: "Grok is not available right now." };
  try {
    const res = await fetchWithTimeout(
      "https://api.x.ai/v1/chat/completions",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: "grok-4.5",
          reasoning_effort: "low",
          temperature: 0.8,
          max_tokens: 400,
          response_format: { type: "json_object" },
          messages: [{ role: "user", content: prompt }],
        }),
      },
      15_000,
    );
    if (!res.ok) return { error: `Grok could not answer (${res.status}).` };
    const body = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    return { text: body.choices?.[0]?.message?.content ?? "" };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return { error: "Grok took too long to answer." };
    }
    return { error: "Grok could not be reached." };
  }
}

async function synthesiseSpeech(text: string): Promise<string | null> {
  const apiKey = process.env.XAI_API_KEY;
  if (!apiKey) return null;
  try {
    const speech = await fetchWithTimeout(
      "https://api.x.ai/v1/tts",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ text, voice_id: "eve", language: "en" }),
      },
      12_000,
    );
    if (!speech.ok) return null;
    const buf = Buffer.from(await speech.arrayBuffer());
    if (buf.byteLength < 32 || buf.byteLength > 1_500_000) return null;
    return buf.toString("base64");
  } catch {
    return null;
  }
}

export const requestClearance = createServerFn({ method: "POST" })
  .validator((input: ClearanceInput): Required<ClearanceInput> => ({
    wish: String(input?.wish ?? "").slice(0, 140),
    warp: clampNum(input?.warp, 0, 8, 0.5),
    heading: clampNum(input?.heading, -100, 100, 0),
    requestId: asRequestId(input?.requestId),
    spoken: input?.spoken === true,
  }))
  .handler(async ({ data }): Promise<FlightResult> => {
    const fingerprint = JSON.stringify([data.wish, data.warp, data.heading, data.spoken]);
    return memoized("clearance", data.requestId, fingerprint, async () => {
      const blocked = gate();
      if (blocked) return { ok: false, error: blocked };
      const spendBlocked = reserveServerSpend(1 + Number(data.spoken));
      if (spendBlocked) return { ok: false, error: spendBlocked };
      const wish = data.wish.trim() || "surprise me";
      const prompt = [
        "You are the flight director of a warp starfield.",
        "Reply with JSON only, no markdown:",
        '{"sector":"2 to 4 words","line":"one spoken sentence under 22 words","steerX":number,"steerY":number,"mood":"amber"|"ice"|"violet"}',
        "steerX and steerY are from -1 to 1. Positive steerX means turn right. Positive steerY means pitch up.",
        `Warp factor: ${data.warp.toFixed(2)}. Heading radians: ${data.heading.toFixed(2)}.`,
        `Pilot wish: ${wish}`,
      ].join("\n");
      const done = await complete(prompt);
      if ("error" in done) return { ok: false, error: done.error };
      const body = takeJson(done.text);
      const sector = String(body?.sector ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 42);
      const line = String(body?.line ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 180);
      if (!sector || !line) {
        return { ok: false, error: "Grok answered in a form I could not fly." };
      }
      const mood = asMood(body?.mood);
      return {
        ok: true,
        sector,
        line,
        steerX: clampNum(body?.steerX, -1, 1, 0),
        steerY: clampNum(body?.steerY, -1, 1, 0),
        mood,
        audioBase64: data.spoken ? await synthesiseSpeech(line) : null,
      };
    });
  });

export const writeFlightLog = createServerFn({ method: "POST" })
  .validator((input: LogInput): Required<LogInput> => {
    const places = Array.isArray(input?.places) ? input.places.slice(0, 24) : [];
    return {
      course: String(input?.course ?? "unnamed")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 240),
      places: places
        .map((place) => ({
          sector: String(place?.sector ?? "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 42),
          line: String(place?.line ?? "")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 180),
          mood: asMood(place?.mood),
        }))
        .filter((place) => place.sector.length > 0),
      requestId: asRequestId(input?.requestId),
      spoken: input?.spoken === true,
    };
  })
  .handler(async ({ data }): Promise<FlightResult> => {
    const fingerprint = JSON.stringify([data.course, data.places, data.spoken]);
    return memoized("log", data.requestId, fingerprint, async () => {
      const blocked = gate();
      if (blocked) return { ok: false, error: blocked };
      const spendBlocked = reserveServerSpend(1 + Number(data.spoken));
      if (spendBlocked) return { ok: false, error: spendBlocked };
      const visited =
        data.places.length === 0
          ? "No named sectors. The course is unnamed. Do not invent a place name."
          : data.places.map((place) => `${place.sector} (${place.mood}): ${place.line}`).join("\n");
      const prompt = [
        "You are writing a ship's log after a warp flight.",
        'Reply with JSON only: {"entry":"one paragraph under 60 words"}',
        "Name only sectors from the visited list. Do not invent sectors, crews, or events that are not implied by those lines.",
        `Nebula colors along the trace, in order: ${data.course || "unnamed"}.`,
        "Visited:",
        visited,
      ].join("\n");
      const done = await complete(prompt);
      if ("error" in done) return { ok: false, error: done.error };
      const body = takeJson(done.text);
      const entry = String(body?.entry ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 600);
      if (!entry) return { ok: false, error: "Grok answered in a form I could not keep." };
      return {
        ok: true,
        entry,
        audioBase64: data.spoken ? await synthesiseSpeech(entry) : null,
      };
    });
  });
