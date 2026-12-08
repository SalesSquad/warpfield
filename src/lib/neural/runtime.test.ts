import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { encode, navFeatures, neuralClearance, neuralLog } from "./runtime.ts";
import { weights } from "./weights.ts";
import { requestClearance, writeFlightLog } from "../clearance.ts";
const receipt = JSON.parse(
  readFileSync(new URL("../../../neural/training-receipt.json", import.meta.url), "utf8"),
);
test("serialized model agrees with independent NumPy and MLX decisions", () => {
  const x = navFeatures("take me left and up through icy blue", 0, 0.5);
  assert.equal(x.length, receipt.parity.features.length);
  for (let i = 0; i < x.length; i++) assert.ok(Math.abs(x[i] - receipt.parity.features[i]) < 1e-6);
  const { hidden, logits } = encode(x);
  for (let i = 0; i < hidden.length; i++)
    assert.ok(Math.abs(hidden[i] - receipt.numpy_reference.hidden[i]) < 0.001);
  for (let i = 0; i < logits.length; i++)
    assert.ok(Math.abs(logits[i] - receipt.numpy_reference.logits[i]) < 0.001);
  for (let i = 0; i < 12; i += 3) {
    const a = Array.from(logits.slice(i, i + 3));
    const b = receipt.parity.logits.slice(i, i + 3);
    assert.equal(a.indexOf(Math.max(...a)), b.indexOf(Math.max(...b)));
  }
});
test("neural generation handles real bilingual directions with bounded steering", () => {
  const cases: [string, number, number, string][] = [
    ["take me left and up through icy blue", -0.65, 0.55, "ice"],
    ["oikealle, nouse, violetti", 0.65, 0.55, "violet"],
    ["straight and level, golden light", 0, 0, "amber"],
    ["somewhere quiet and cold", 0, 0, "ice"],
    ["veer right and drop altitude", 0.65, -0.55, "amber"],
    ["vie minut vasemmalle päin", -0.65, 0, "amber"],
  ];
  for (const [text, x, y, mood] of cases) {
    const r = neuralClearance(text, 0, 0.5);
    assert.equal(r.steerX, x, text);
    assert.equal(r.steerY, y, text);
    assert.equal(r.mood, mood, text);
    assert.ok(r.line.includes(r.sector));
    assert.deepEqual(r, neuralClearance(text, 0, 0.5));
  }
  assert.equal(neuralClearance(cases[0][0], 0, 0.5).evidence.backend, "browser-cpu");
});
test("ambiguous and negated direction fails closed; no unknown motion", () => {
  for (const prompt of [
    "not left",
    "go left or right",
    "please do not turn right",
    "",
    "unrecognized unrelated prompt",
  ]) {
    const r = neuralClearance(prompt, 0, 0.5);
    assert.equal(r.steerX, 0, prompt);
    assert.equal(r.steerY, 0, prompt);
  }
});
test("log decoder copies only observed places and bounded counts", () => {
  const moods = ["amber", "ice", "violet"];
  for (let n = 0; n <= 24; n++) {
    const places = Array.from({ length: n }, (_, i) => ({
      sector: "Recorded-" + i,
      mood: moods[i % 3],
    }));
    const result = neuralLog(places);
    if (!n) {
      assert.match(result.entry, /No (named sectors reached|sector arrivals)/);
      continue;
    }
    assert.match(result.entry, new RegExp("\\b" + n + "\\b"));
    for (const name of result.entry.match(/Recorded-\d+/g) ?? [])
      assert.ok(places.some((p) => p.sector === name));
    for (const p of places.slice(-5)) assert.ok(result.entry.includes(p.sector));
  }
});
test("all AI replacements execute with network disabled and expose evidence", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("network prohibited");
  };
  try {
    const c = await requestClearance({
      data: { wish: "right, up, violet", heading: 0, warp: 1, spoken: true },
    });
    assert.equal(c.ok, true);
    if (c.ok) {
      assert.ok(c.evidence.model);
      assert.equal(c.audioBase64, null);
    }
    const l = await writeFlightLog({
      data: {
        places: [{ sector: "Safe Meridian", mood: "ice", line: "confirmed" }],
        course: "ice",
        spoken: true,
      },
    });
    assert.equal(l.ok, true);
    if (l.ok && "entry" in l) assert.match(l.entry, /Safe Meridian/);
  } finally {
    globalThis.fetch = original;
  }
});

test("adaptive sparse encoder preserves every Float32 bit of the dense reference", () => {
  function reference(name: "e1" | "e2" | "action", x: Float32Array, relu: boolean) {
    const p = weights.layers[name];
    const raw = atob(p.weight);
    const w = Float32Array.from(raw, (c) => {
      const q = c.charCodeAt(0);
      return (q > 127 ? q - 256 : q) * p.scale;
    });
    const result = new Float32Array(p.output);
    for (let j = 0; j < p.output; j++) {
      let v = p.bias[j];
      for (let i = 0; i < p.input; i++) v += w[j * p.input + i] * x[i];
      result[j] = relu ? Math.max(0, v) : v;
    }
    return result;
  }
  const texts = ["left and up", "oikealle, nouse, violetti", "", "not left", "🪐 tähtisumu"];
  const inputs = [
    ...Array.from({ length: 64 }, (_, i) =>
      navFeatures(texts[i % texts.length], i / 10, i % 9),
    ),
    new Float32Array(weights.featureDim + weights.stateDim),
    Float32Array.from({ length: weights.featureDim + weights.stateDim }, (_, i) =>
      Math.sin(i),
    ),
  ];
  for (const x of inputs) {
    const hidden = reference("e2", reference("e1", x, true), true);
    const actual = encode(x);
    assert.deepEqual(actual.hidden, hidden);
    assert.deepEqual(actual.logits, reference("action", hidden, false));
  }
  const invalid = new Float32Array(weights.featureDim + weights.stateDim);
  invalid[0] = NaN;
  assert.throws(() => encode(invalid), /Nonfinite prediction/);
  invalid[0] = Infinity;
  assert.throws(() => encode(invalid), /Nonfinite prediction/);
});
