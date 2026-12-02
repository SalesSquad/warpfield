import { DESTINATIONS, validateProgram, type MissionOp } from "./program.ts";
const B = 4096,
  D = 32,
  C = 9,
  HEADER = 28,
  SIZE = HEADER + B * D + D * C + C * 4;
const encoder = new TextEncoder();
const names = /(?:^|(?<=[^\p{L}\p{N}_]))(home|aurora|ember|frost|silver)(?![\p{L}\p{N}_])/gu;
const numbers = /(?<!\d)-?\d+(?:\.\d+)?/gu;
export function canonical(text: string) {
  return text
    .toLowerCase()
    .replace(names, "destslot")
    .replace(numbers, "numslot")
    .trim()
    .replace(/\s+/gu, " ");
}
function hash(s: string) {
  let h = 2166136261;
  for (const b of encoder.encode(s)) h = Math.imul(h ^ b, 16777619) >>> 0;
  return h % B;
}
export function operationIds(text: string): number[] {
  const out: number[] = [];
  for (const raw of canonical(text).match(/[\p{L}\p{N}]+/gu) ?? []) {
    const w = Array.from("^" + raw + "$");
    for (let n = 1; n <= 5; n++)
      for (let i = 0; i + n <= w.length; i++) {
        out.push(hash(w.slice(i, i + n).join("")));
        if (out.length === 256) return out;
      }
  }
  return out.length ? out : [0];
}
export class OperationModel {
  private table: Int8Array;
  private head: Int8Array;
  private bias: Float32Array;
  private scale: number;
  constructor(bytes: ArrayBuffer) {
    if (bytes.byteLength !== SIZE) throw Error("Invalid WFO7 model length");
    const v = new DataView(bytes);
    if (
      v.getUint32(0, false) !== 0x57464f37 ||
      v.getUint32(4, true) !== 1 ||
      v.getUint32(8, true) !== B ||
      v.getUint32(12, true) !== D ||
      v.getUint32(16, true) !== C
    )
      throw Error("Invalid WFO7 header");
    const es = v.getFloat32(20, true),
      ws = v.getFloat32(24, true);
    if (![es, ws].every((x) => Number.isFinite(x) && x > 0)) throw Error("Invalid scale");
    this.scale = es * ws;
    this.table = new Int8Array(bytes, HEADER, B * D);
    this.head = new Int8Array(bytes, HEADER + B * D, D * C);
    this.bias = Float32Array.from({ length: C }, (_, i) =>
      v.getFloat32(HEADER + B * D + D * C + i * 4, true),
    );
    if (!this.bias.every(Number.isFinite)) throw Error("Invalid bias");
  }
  classify(text: string) {
    const ids = operationIds(text),
      e = new Int32Array(D),
      z = new Float32Array(C);
    for (const id of ids) for (let j = 0; j < D; j++) e[j] += this.table[id * D + j];
    for (let i = 0; i < C; i++) {
      let s = 0;
      for (let j = 0; j < D; j++) s += e[j] * this.head[i * D + j];
      z[i] = (s * this.scale) / ids.length + this.bias[i];
    }
    let top = 0;
    for (let i = 1; i < C; i++) if (z[i] > z[top]) top = i;
    const confidence = 1 / z.reduce((s, v) => s + Math.exp(v - z[top]), 0);
    return { id: top, confidence };
  }
  propose(text: string): { ops: MissionOp[]; confidences: number[] } {
    if (typeof text !== "string" || text.length > 2048) throw Error("Mission instruction too long");
    const clauses = text
      .split(/[\n;]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!clauses.length || clauses.length > 16)
      throw Error("Use one instruction per line, up to 16");
    const confidences: number[] = [],
      ops = clauses.map((clause) => {
        const { id, confidence } = this.classify(clause);
        confidences.push(confidence);
        return bindOperation(id, clause);
      });
    return { ops: validateProgram(ops), confidences };
  }
}
export function bindOperation(id: number, text: string): MissionOp {
  const dest = [...text.toLowerCase().matchAll(names)].map(
    (m) => DESTINATIONS.find((d) => d.key === m[1])!.id,
  );
  const num = [...text.matchAll(numbers)].map((m) => Number(m[0]));
  if (num.some((n) => !Number.isFinite(n))) throw Error("Invalid number");
  const noDest = dest.length === 0,
    noNum = num.length === 0;
  if (id === 0 && dest.length === 1 && noNum) return { op: "navigate", destination: dest[0] };
  if (id === 1 && noDest && num.length === 1)
    return { op: "avoid", clearance: Math.round(num[0] * 1024) };
  if (id === 2 && noDest && num.length === 2)
    return { op: "maintain", altitude: Math.round(num[0] * 1024), ticks: Math.round(num[1] * 60) };
  if (id === 3 && noDest && noNum) return { op: "optimize", objective: "time" };
  if (id === 4 && noDest && noNum) return { op: "optimize", objective: "effort" };
  if (id === 5 && noDest && num.length === 1) return { op: "wait", ticks: Math.round(num[0] * 60) };
  if (id === 6 && noNum && (noDest || (dest.length === 1 && dest[0] === 0)))
    return { op: "return" };
  if (id === 7 && dest.length === 1 && noNum && (dest[0] === 3 || dest[0] === 4))
    return { op: "transit", gate: dest[0] };
  throw Error("Clarify instruction or use typed program: " + text.slice(0, 100));
}
