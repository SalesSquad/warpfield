import { composeTyped, type TypedPrediction } from "../../../neural/v5/atom_runtime.mjs";

const B = 32768,
  D = 32,
  C = 21,
  HEADER = 28;
const SIZE = HEADER + B * D + D * C + C * 4;
const encoder = new TextEncoder();
function hash(text: string): number {
  let h = 2166136261;
  for (const byte of encoder.encode(text)) h = Math.imul(h ^ byte, 16777619) >>> 0;
  return h % B;
}
export function subwordIds(text: string): number[] {
  const out: number[] = [];
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    const w = Array.from("^" + word + "$");
    for (let n = 1; n <= 5; n++)
      for (let i = 0; i + n <= w.length; i++) {
        out.push(hash(w.slice(i, i + n).join("")));
        if (out.length === 256) return out;
      }
    out.push(hash("W:" + word));
    if (out.length === 256) return out;
  }
  return out.length ? out : [0];
}
export class SubwordPlanner {
  private readonly table: Int8Array;
  private readonly head: Int8Array;
  private readonly bias: Float32Array;
  private readonly scale: number;
  constructor(bytes: ArrayBuffer, privateThreshold = 0) {
    if (bytes.byteLength !== SIZE) throw Error("Invalid WFS6 artifact length");
    const v = new DataView(bytes);
    if (
      v.getUint32(0, false) !== 0x57465336 ||
      v.getUint32(4, true) !== 1 ||
      v.getUint32(8, true) !== B ||
      v.getUint32(12, true) !== D ||
      v.getUint32(16, true) !== C
    )
      throw Error("Invalid WFS6 artifact header");
    const es = v.getFloat32(20, true),
      ws = v.getFloat32(24, true);
    if (
      ![es, ws].every((x) => Number.isFinite(x) && x > 0) ||
      !Number.isFinite(privateThreshold) ||
      privateThreshold < 0 ||
      privateThreshold > 1
    )
      throw Error("Invalid WFS6 scale or threshold");
    this.threshold = privateThreshold;
    this.scale = es * ws;
    this.table = new Int8Array(bytes, HEADER, B * D);
    this.head = new Int8Array(bytes, HEADER + B * D, D * C);
    this.bias = Float32Array.from({ length: C }, (_, j) =>
      v.getFloat32(HEADER + B * D + D * C + j * 4, true),
    );
    if (!this.bias.every(Number.isFinite)) throw Error("Invalid WFS6 bias");
  }
  readonly threshold: number;
  classify(text: string) {
    const ids = subwordIds(text),
      e = new Int32Array(D);
    for (const id of ids) for (let j = 0; j < D; j++) e[j] += this.table[id * D + j];
    const z = new Float32Array(C);
    for (let i = 0; i < C; i++) {
      let sum = 0;
      for (let j = 0; j < D; j++) sum += e[j] * this.head[i * D + j];
      z[i] = (sum * this.scale) / ids.length + this.bias[i];
    }
    let top = 0;
    for (let i = 1; i < C; i++) if (z[i] > z[top]) top = i;
    const confidence = 1 / z.reduce((s, v) => s + Math.exp(v - z[top]), 0);
    return { id: confidence < this.threshold ? C - 1 : top, confidence };
  }
  predict(prompt: string): TypedPrediction {
    return { ...composeTyped(prompt, (s) => this.classify(s)), backend: "own-int8-subword" };
  }
}
