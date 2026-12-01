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


const clean = (v: unknown, n: number) => typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0,n) : "";
function hash(s: string): number {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}
const sectors = ["Silent Meridian", "Glass Horizon", "Amber Reach", "Violet Passage", "Frost Lantern", "Distant Halo"];
export async function requestClearance({data}: {data: ClearanceInput}): Promise<FlightResult> {
  const wish = clean(data.wish,140).toLowerCase();
  const h = hash(wish + ":" + (Number.isFinite(data.heading) ? data.heading.toFixed(2) : "0"));
  const mood: Mood = /ice|cold|frost|jää/.test(wish) ? "ice" : /violet|purple/.test(wish) ? "violet" : /amber|warm/.test(wish) ? "amber" : (["amber","ice","violet"] as const)[h % 3]!;
  const sector = sectors[h % sectors.length]!;
  const steerX = /\b(left|west|vasen)\b/.test(wish) ? -0.65 : /\b(right|east|oikea)\b/.test(wish) ? 0.65 : ((h % 101)-50)/100;
  const steerY = /\b(up|north|ylös)\b/.test(wish) ? 0.55 : /\b(down|south|alas)\b/.test(wish) ? -0.55 : ((h >>> 8)%61-30)/100;
  return {ok:true, sector, line: "Local navigation: course set for " + sector + ".", steerX, steerY, mood, audioBase64:null};
}
export async function writeFlightLog({data}: {data: LogInput}): Promise<FlightResult> {
  const places = (Array.isArray(data.places) ? data.places : []).slice(0,24).map(p=>clean(p?.sector,42)).filter(Boolean);
  const entry = places.length ? "Recorded sectors (" + places.length + "): " + places.slice(-5).join(", ") + "." : "Flight recorded. No named sectors reached.";
  return {ok:true, entry, audioBase64:null};
}
export function speakLocally(text: string): void {
  try {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    const voice = window.speechSynthesis.getVoices().find(v=>v.localService && v.lang.startsWith("en"));
    if (!voice) return;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  } catch { /* text remains available */ }
}
