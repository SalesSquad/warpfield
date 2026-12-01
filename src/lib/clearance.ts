import { neuralClearance, neuralLog, type ModelEvidence } from "./neural/runtime.ts";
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
  evidence: ModelEvidence;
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
  evidence: ModelEvidence;
};

export type FlightResult = ClearanceOk | LogOk | { ok: false; error: string };

const clean = (v: unknown, n: number) =>
  typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "";
const fallbackEvidence: ModelEvidence = {
  model: "deterministic-local",
  backend: "deterministic-fallback",
  reason: "Neural execution unavailable",
};
export async function requestClearance({ data }: { data: ClearanceInput }): Promise<FlightResult> {
  const wish = clean(data.wish, 140);
  try {
    return { ok: true, ...neuralClearance(wish, data.heading, data.warp), audioBase64: null };
  } catch {
    return {
      ok: true,
      sector: "Silent Meridian",
      line: "Local fallback: maintaining course.",
      steerX: 0,
      steerY: 0,
      mood: "amber",
      audioBase64: null,
      evidence: fallbackEvidence,
    };
  }
}
export async function writeFlightLog({ data }: { data: LogInput }): Promise<FlightResult> {
  const places = (Array.isArray(data.places) ? data.places : [])
    .slice(0, 24)
    .map((p) => ({ sector: clean(p?.sector, 42), mood: clean(p?.mood, 12) }))
    .filter((p) => p.sector);
  try {
    return { ok: true, ...neuralLog(places), audioBase64: null };
  } catch {
    return {
      ok: true,
      entry: places.length
        ? "Recorded sectors (" +
          places.length +
          "): " +
          places
            .slice(-5)
            .map((p) => p.sector)
            .join(", ") +
          "."
        : "Flight recorded. No named sectors reached.",
      audioBase64: null,
      evidence: fallbackEvidence,
    };
  }
}
export function speakLocally(text: string): void {
  try {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    const voice = window.speechSynthesis
      .getVoices()
      .find((v) => v.localService && v.lang.startsWith("en"));
    if (!voice) return;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  } catch {
    /* text remains available */
  }
}
