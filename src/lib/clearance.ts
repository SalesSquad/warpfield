import { createServerFn } from "@tanstack/react-start";

type Mood = "amber" | "ice" | "violet";

export type ClearanceInput = {
  wish: string;
  warp: number;
  heading: number;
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
};

export type LogOk = {
  ok: true;
  entry: string;
  audioBase64: string | null;
};

export type FlightResult = ClearanceOk | LogOk | { ok: false; error: string };

let lastAt = 0;

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function asMood(v: unknown): Mood {
  return v === "ice" || v === "violet" ? v : "amber";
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

async function complete(prompt: string): Promise<{ text: string } | { error: string }> {
  const apiKey = process.env.XAI_API_KEY;
  if (!apiKey) return { error: "Grok is not available right now." };
  try {
    const res = await fetch("https://api.x.ai/v1/chat/completions", {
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
    });
    if (!res.ok) return { error: `Grok could not answer (${res.status}).` };
    const body = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    return { text: body.choices?.[0]?.message?.content ?? "" };
  } catch {
    return { error: "Grok could not be reached." };
  }
}

async function speak(text: string): Promise<string | null> {
  const apiKey = process.env.XAI_API_KEY;
  if (!apiKey) return null;
  try {
    const speech = await fetch("https://api.x.ai/v1/tts", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ text, voice_id: "eve", language: "en" }),
    });
    if (!speech.ok) return null;
    const buf = Buffer.from(await speech.arrayBuffer());
    if (buf.byteLength < 32 || buf.byteLength > 1_500_000) return null;
    return buf.toString("base64");
  } catch {
    return null;
  }
}

export const requestClearance = createServerFn({ method: "POST" })
  .validator((input: ClearanceInput): ClearanceInput => ({
    wish: String(input?.wish ?? "").slice(0, 140),
    warp: clampNum(input?.warp, 0, 8, 0.5),
    heading: clampNum(input?.heading, -100, 100, 0),
  }))
  .handler(async ({ data }): Promise<FlightResult> => {
    const blocked = gate();
    if (blocked) return { ok: false, error: blocked };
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
    if (!sector || !line) return { ok: false, error: "Grok answered in a form I could not fly." };
    const mood = asMood(body?.mood);
    return {
      ok: true,
      sector,
      line,
      steerX: clampNum(body?.steerX, -1, 1, 0),
      steerY: clampNum(body?.steerY, -1, 1, 0),
      mood,
      audioBase64: await speak(line),
    };
  });

export const writeFlightLog = createServerFn({ method: "POST" })
  .validator((input: LogInput): LogInput => {
    const places = Array.isArray(input?.places) ? input.places.slice(0, 24) : [];
    return {
      course: String(input?.course ?? "unnamed")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 240),
      places: places.map((place) => ({
        sector: String(place?.sector ?? "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 42),
        line: String(place?.line ?? "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 180),
        mood: asMood(place?.mood),
      })).filter((place) => place.sector.length > 0),
    };
  })
  .handler(async ({ data }): Promise<FlightResult> => {
    const blocked = gate();
    if (blocked) return { ok: false, error: blocked };
    const visited =
      data.places.length === 0
        ? "No named sectors. The course is unnamed. Do not invent a place name."
        : data.places
            .map((place) => `${place.sector} (${place.mood}): ${place.line}`)
            .join("\n");
    const prompt = [
      "You are writing a ship's log after a warp flight.",
      "Reply with JSON only: {\"entry\":\"one paragraph under 60 words\"}",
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
    return { ok: true, entry, audioBase64: await speak(entry) };
  });
