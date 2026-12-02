import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { OperationModel, bindOperation } from "./semantic.ts";
const bytes = (s: string) => Uint8Array.from(readFileSync(new URL(s, import.meta.url))).buffer;
test("own four-language operation model matches independent NumPy quantized fixture", () => {
  for (const [model, fixture] of [
    ["./operations.bin", "../../../neural/v7/evidence/fixture.json"],
    [
      "../../../neural/v7/artifacts/operations-large.bin",
      "../../../neural/v7/evidence/large-fixture.json",
    ],
  ]) {
    const m = new OperationModel(bytes(model)),
      f = JSON.parse(readFileSync(new URL(fixture, import.meta.url), "utf8"));
    for (let i = 0; i < f.rows.length; i++)
      assert.equal(m.classify(f.rows[i].text).id, f.predictions[i], f.rows[i].text);
  }
});
test("semantic slots are grounded and ambiguity fails closed", () => {
  assert.deepEqual(bindOperation(0, "fly to aurora"), { op: "navigate", destination: 1 });
  assert.deepEqual(bindOperation(2, "pidä korkeus -20 ajan 2 sekuntia"), {
    op: "maintain",
    altitude: -20480,
    ticks: 120,
  });
  assert.throws(() => bindOperation(0, "aurora or frost"), /Clarify/);
  assert.throws(() => bindOperation(8, "explain gravity"), /Clarify/);
  assert.throws(() => bindOperation(7, "transit ember"), /Clarify/);
});
