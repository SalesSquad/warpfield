import { createServerFn } from "@tanstack/react-start";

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
  mood: "amber" | "ice" | "violet";
  audioBase64: string | null;
};

export type ClearanceResult = ClearanceOk | { ok: false; error: string };

type Parsed = {
  sector: string;
  line: string;
  steerX: number;
  steerY: number;
  mood: "amber" | "ice" | "violet";
};

let lastAt = 0;

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function parseClearance(raw: string): Parsed | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    return null;
  }
  const sector = String(body.sector ?? "").replace(/\s+/g, " ").trim().slice(0, 42);
  const line = String(body.line ?? "").replace(/\s+/g, " ").trim().slice(0, 180);
  if (!sector || !line) return null;
  const moodRaw = String(body.mood ?? "amber");
  const mood = moodRaw === "ice" || moodRaw === "violet" ? moodRaw : "amber";
  return {
    sector,
    line,
    steerX: clampNum(body.steerX, -1, 1, 0),
    steerY: clampNum(body.steerY, -1, 1, 0),
    mood,
  };
}

export const requestClearance = createServerFn({ method: "POST" })
  .validator((input: ClearanceInput): ClearanceInput => ({
    wish: String(input?.wish ?? "").slice(0, 140),
    warp: clampNum(input?.warp, 0, 8, 0.5),
    heading: clampNum(input?.heading, -100, 100, 0),
  }))
  .handler(async ({ data }): Promise<ClearanceResult> => {
    const now = Date.now();
    if (now - lastAt < 2500) {
      return { ok: false, error: "Give the channel a second." };
    }
    lastAt = now;

    const apiKey = process.env.XAI_API_KEY;
    if (!apiKey) return { ok: false, error: "Grok is not available right now." };

    const wish = data.wish.trim() || "surprise me";
    const prompt = [
      "You are the flight director of a warp starfield.",
      "Reply with JSON only, no markdown:",
      '{"sector":"2 to 4 words","line":"one spoken sentence under 22 words","steerX":number,"steerY":number,"mood":"amber"|"ice"|"violet"}',
      "steerX and steerY are from -1 to 1. Positive steerX means turn right. Positive steerY means pitch up.",
      `Warp factor: ${data.warp.toFixed(2)}. Heading radians: ${data.heading.toFixed(2)}.`,
      `Pilot wish: ${wish}`,
    ].join("\n");

    let text = "";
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
          temperature: 0.9,
          max_tokens: 500,
          response_format: { type: "json_object" },
          messages: [{ role: "user", content: prompt }],
        }),
      });
      if (!res.ok) return { ok: false, error: `Grok could not answer (${res.status}).` };
      const body = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      text = body.choices?.[0]?.message?.content ?? "";
    } catch {
      return { ok: false, error: "Grok could not be reached." };
    }

    const parsed = parseClearance(text);
    if (!parsed) return { ok: false, error: "Grok answered in a form I could not fly." };

    let audioBase64: string | null = null;
    try {
      const speech = await fetch("https://api.x.ai/v1/tts", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          text: parsed.line,
          voice_id: "eve",
          language: "en",
        }),
      });
      if (speech.ok) {
        const buf = Buffer.from(await speech.arrayBuffer());
        if (buf.byteLength > 32 && buf.byteLength < 1_500_000) {
          audioBase64 = buf.toString("base64");
        }
      }
    } catch {
      audioBase64 = null;
    }

    return { ok: true, ...parsed, audioBase64 };
  });
