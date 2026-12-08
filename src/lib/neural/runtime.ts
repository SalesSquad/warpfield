import { weights } from "./weights.ts";

type Layer = { input: number; output: number; scale: number; weight: string; bias: number[] };
type Mood = "amber" | "ice" | "violet";
const MOODS: Mood[] = ["amber", "ice", "violet"];
export type ModelEvidence = {
  model: string;
  backend: "browser-cpu" | "deterministic-fallback";
  confidence?: number;
  reason?: string;
};
type Prepared = { input: number; output: number; weight: Float32Array; bias: number[] };
const prepared = new Map<string, Prepared>();
function layer(name: keyof typeof weights.layers): Prepared {
  const prior = prepared.get(name);
  if (prior) return prior;
  const raw: Layer = weights.layers[name];
  const bytes = atob(raw.weight);
  if (
    bytes.length !== raw.input * raw.output ||
    raw.bias.length !== raw.output ||
    !Number.isFinite(raw.scale) ||
    raw.scale <= 0
  )
    throw new Error("Invalid model shape");
  const w = new Float32Array(bytes.length);
  for (let i = 0; i < w.length; i++) {
    const q = bytes.charCodeAt(i);
    w[i] = (q > 127 ? q - 256 : q) * raw.scale;
  }
  const out = { input: raw.input, output: raw.output, weight: w, bias: raw.bias };
  prepared.set(name, out);
  return out;
}
function dense(name: keyof typeof weights.layers, x: Float32Array, relu = false): Float32Array {
  const p = layer(name);
  if (x.length !== p.input) throw new Error("Model input mismatch");
  // Only dispatch sparse input layers when every operand is finite. Preserve
  // the original left-to-right accumulation order and dense fallback.
  let active: Uint32Array | undefined;
  let count = 0;
  if (name === "e1" || name === "d1") {
    const indices = new Uint32Array(x.length);
    let finite = true;
    for (let i = 0; i < x.length; i++) {
      if (!Number.isFinite(x[i])) {
        finite = false;
        break;
      }
      if (x[i] !== 0) indices[count++] = i;
    }
    if (finite && count * 2 < x.length) active = indices;
  }
  const y = new Float32Array(p.output);
  for (let j = 0; j < p.output; j++) {
    const offset = j * p.input;
    let v = p.bias[j];
    if (active) {
      for (let k = 0; k < count; k++) {
        const i = active[k];
        v += p.weight[offset + i] * x[i];
      }
    }
    // A dense replay for zero preserves even signed-zero behavior.
    if (!active || v === 0) {
      v = p.bias[j];
      for (let i = 0; i < p.input; i++) v += p.weight[offset + i] * x[i];
    }
    y[j] = relu ? Math.max(0, v) : v;
    if (!Number.isFinite(y[j])) throw new Error("Nonfinite prediction");
  }
  return y;
}
export function features(text: string, state: number[]): Float32Array {
  const D = weights.featureDim;
  if (state.length !== weights.stateDim || !state.every(Number.isFinite))
    throw new Error("Invalid state");
  const x = new Float32Array(D + state.length);
  const words =
    text
      .toLowerCase()
      .replace(/\s+/gu, " ")
      .trim()
      .slice(0, 140)
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  for (const word of words) {
    const w = Array.from("^" + word + "$");
    for (const n of [2, 3, 4])
      for (let j = 0; j + n <= w.length; j++) {
        let h = 2166136261;
        for (let k = j; k < j + n; k++) h = Math.imul(h ^ w[k].charCodeAt(0), 16777619) >>> 0;
        x[h % D] += h >>> 31 === 0 ? 1 : -1;
      }
  }
  let norm = 0;
  for (let i = 0; i < D; i++) norm += x[i] * x[i];
  norm = Math.sqrt(norm);
  if (norm) for (let i = 0; i < D; i++) x[i] /= norm;
  x.set(state, D);
  return x;
}
export function navFeatures(wish: string, heading: number, warp: number): Float32Array {
  const h = Number.isFinite(heading) ? heading : 0,
    v = Number.isFinite(warp) ? Math.max(0, Math.min(8, warp)) : 0;
  return features(wish, [0, Math.sin(h), Math.cos(h), v / 8, 0, 0, 0, 0, 0, 0, 0, 0]);
}
export function encode(x: Float32Array) {
  const hidden = dense("e2", dense("e1", x, true), true);
  return { hidden, logits: dense("action", hidden) };
}
const V = weights.vocab,
  index = new Map(V.map((t, i) => [t, i]));
function decodeStep(hidden: Float32Array, previous: number, position: number) {
  const x = new Float32Array(hidden.length + V.length + weights.sequenceLength);
  x.set(hidden);
  x[hidden.length + previous] = 1;
  x[hidden.length + V.length + position] = 1;
  return dense("d2", dense("d1", x, true));
}
function constrainedDecode(hidden: Float32Array, candidates: string[]): string[] {
  let options = candidates.map((s) => s.split(" ").concat("<eos>"));
  const out: string[] = [];
  let previous = 0;
  for (let p = 0; p < weights.sequenceLength; p++) {
    const allowed = [...new Set(options.map((s) => s[p]).filter(Boolean))];
    if (!allowed.length) throw new Error("Grammar exhausted");
    const scores = decodeStep(hidden, previous, p);
    allowed.sort(
      (a, b) => scores[index.get(b)!] - scores[index.get(a)!] || index.get(a)! - index.get(b)!,
    );
    const chosen = allowed[0];
    if (chosen === "<eos>") return out;
    out.push(chosen);
    previous = index.get(chosen)!;
    options = options.filter((s) => s[p] === chosen);
  }
  throw new Error("Decoder exceeded grammar bound");
}
function top(logits: Float32Array, start: number) {
  const values = Array.from(logits.slice(start, start + 3));
  const max = Math.max(...values);
  const i = values.indexOf(max),
    p = 1 / values.reduce((sum, v) => sum + Math.exp(v - max), 0);
  return { i, p };
}
// Explicit contradiction/negation guard. Unknown free text is not an authoritative steering command.
const axisPatterns = [
  [
    /(?:\b(?:left\w*|west\w*|port(?:ward)?|paapuuri\w*|vasem\w*|län\w*)\b)/iu,
    /(?:\b(?:straight\w*|ahead|suoraa\w*|suoraan|eteenpäin)\b)/iu,
    /(?:\b(?:right\w*|east\w*|starboard\w*|oikea\w*|itään|itäsuun\w*)\b)/iu,
  ],
  [
    /(?:\b(?:down\w*|descend\w*|lower\w*|drop altitude|south\w*|alas\w*|laske\w*|etel\w*)\b)/iu,
    /(?:\b(?:level|flat|maintain altitude|keep height|vaakasuor\w*|samalla korkeudella)\b)/iu,
    /(?:\b(?:up\w*|climb\w*|ascend\w*|rise|raise the nose|north\w*|ylös\w*|nouse\w*|pohjois\w*)\b)/iu,
  ],
  [
    /(?:\b(?:amber\w*|warm\w*|gold\w*|copper\w*|sunlit|lämmin\w*|lämpim\w*|kulta\w*|meripihka\w*)\b)/iu,
    /(?:\b(?:ice\w*|icy|cold\w*|frost\w*|blue|glacial|jää\w*|jäi\w*|kylm\w*|sininen)\b)/iu,
    /(?:\b(?:violet\w*|purple\w*|amethyst\w*|indigo|lavender|purppur\w*|liila\w*)\b)/iu,
  ],
];
export function guardedIntent(wish: string, logits: Float32Array) {
  const negated = /\b(?:not|don't|do not|avoid|never|no turn|no climb|no ascent|älä|ei)\b/iu.test(
    wish,
  );
  const heads = [0, 3, 6, 9].map((n) => top(logits, n));
  const evidence = axisPatterns.map((group) =>
    group.map((p, i) => (p.test(wish) ? i : -1)).filter((i) => i >= 0),
  );
  const targets = [1, 1, 0];
  let fallback = negated;
  for (let i = 0; i < 3; i++) {
    const known = evidence[i];
    if (negated || known.length > 1) {
      fallback = true;
      continue;
    }
    if (known.length === 1) {
      targets[i] = known[0];
      if (heads[i].i !== known[0] || heads[i].p < 0.7) fallback = true;
    } else if (heads[i].i !== targets[i] || heads[i].p < 0.7) fallback = true;
  }
  return { targets, confidence: Math.min(...heads.slice(0, 3).map((h) => h.p)), fallback };
}
export function neuralClearance(wish: string, heading: number, warp: number) {
  const { hidden, logits } = encode(navFeatures(wish, heading, warp));
  const guard = guardedIntent(wish, logits);
  const [a, b, m] = guard.targets;
  const choices = weights.adjectives[m].flatMap((adj) =>
    weights.nouns.flatMap((noun) =>
      weights.navLines.flat().map((line) => adj + " " + noun + " | " + line),
    ),
  );
  const decoded = constrainedDecode(hidden, choices);
  const split = decoded.indexOf("|");
  if (split !== 2) throw new Error("Invalid navigation generation");
  const sector = decoded.slice(0, split).join(" ");
  const line = decoded
    .slice(split + 1)
    .join(" ")
    .replaceAll("{sector}", () => sector)
    .replace(/ +([.,:])/g, "$1");
  const evidence: ModelEvidence = guard.fallback
    ? {
        model: weights.version,
        backend: "deterministic-fallback",
        confidence: guard.confidence,
        reason: "Explicit intent guard applied; text still neural and grammar constrained",
      }
    : { model: weights.version, backend: "browser-cpu", confidence: guard.confidence };
  // Guarded targets equal neural heads only on accepted model inference.
  return { sector, line, steerX: (a - 1) * 0.65, steerY: (b - 1) * 0.55, mood: MOODS[m], evidence };
}
export function neuralLog(places: { sector: string; mood: string }[]) {
  const n = places.length,
    hist = [0, 0, 0];
  let trans = 0,
    last = -1;
  for (const p of places) {
    const m = MOODS.indexOf(p.mood as Mood);
    if (m >= 0) {
      hist[m]++;
      if (last >= 0 && m !== last) trans++;
      last = m;
    }
  }
  const state = [
    1,
    0,
    0,
    0,
    n / 24,
    ...hist.map((v) => v / Math.max(1, n)),
    trans / 24,
    ...MOODS.map((_, i) => Number(i === last)),
  ];
  const { hidden } = encode(features("", state));
  const tokens = constrainedDecode(hidden, n ? weights.fullLogs : weights.emptyLogs);
  const entry = tokens
    .join(" ")
    .replace(/ +([.,:])/g, "$1")
    .replaceAll("{count}", String(n))
    .replaceAll("{places}", () =>
      places
        .slice(-5)
        .map((p) => p.sector)
        .join(", "),
    );
  return { entry, evidence: { model: weights.version, backend: "browser-cpu" } as ModelEvidence };
}
