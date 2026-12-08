import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import pin from "../src/lib/atlas/world-pin.json" with { type: "json" };
const hash = (b) => createHash("sha256").update(b).digest("hex");
const old = readFileSync(process.argv[2]),
  next = readFileSync("src/lib/authority/warp_core.wasm"),
  pack = readFileSync("public/living-atlas/world.wfa");
assert.equal(hash(old), "c6fa4c9a06ebba2b47eb40a7eacc5d86668bb1d4ce8130fd60c183349177cf58");
assert.equal(hash(next), pin.flightSha256);
assert.equal(hash(pack), pin.packSha256);
const mods = await Promise.all([old, next].map((b) => WebAssembly.compile(b)));
function create(m) {
  const a = new WebAssembly.Instance(m, {}).exports;
  assert.equal(a.wf_init(), 1);
  assert.equal(a.wf_atlas_load_begin(pack.length), 1);
  for (let i = 0; i < pack.length; i++) assert.equal(a.wf_atlas_load_byte(i, pack[i]), 1);
  assert.equal(a.wf_atlas_install(), 1);
  return a;
}
const seed = [
  [0, 3],
  [1, 3],
  [2, 3],
];
const cases = Array.from({ length: 80 }, (_, i) => [
  [0, 1 + (i % 19)],
  [1, 1 + ((i * 7) % 29)],
  [2, 1 + ((i * 13) % 31)],
]);
function preview(a, req) {
  assert.equal(a.wf_atlas_program_begin(), 1);
  for (const [i, d] of req) assert.equal(a.wf_atlas_program_add(i, d), 1);
  assert.equal(a.wf_atlas_program_finalize(), 1);
  const fields = [0, 1, 2, 3, 4, 8].map((i) => a.wf_atlas_get(i).toString());
  const points = Array.from({ length: Number(fields[3]) }, (_, i) =>
    [0, 1, 2].map((j) => a.wf_atlas_waypoint(i, j).toString()),
  );
  const visits = req.map((_, i) => [0, 1].map((j) => a.wf_atlas_visit(i, j).toString()));
  return { fields, points, visits, reused: Number(a.wf_atlas_get(10)) };
}
const [a, b] = mods.map(create);
preview(a, seed);
preview(b, seed);
let logical = 0,
  oldReused = 0,
  newReused = 0;
for (const [i, r] of cases.entries()) {
  if (i % 8 === 0) {
    assert.equal(a.wf_step(0, 0, 0, 0), 1);
    assert.equal(b.wf_step(0, 0, 0, 0), 1);
  }
  const { reused: x, ...p } = preview(a, r),
    { reused: y, ...q } = preview(b, r);
  assert.deepEqual(p, q);
  assert.equal(a.wf_get(10), b.wf_get(10));
  logical += Number(p.fields[4]);
  oldReused += x;
  newReused += y;
}
function timed(m) {
  const a = create(m);
  preview(a, seed);
  const t = performance.now();
  for (const [i, r] of cases.entries()) {
    if (i % 8 === 0) assert.equal(a.wf_step(0, 0, 0, 0), 1);
    preview(a, r);
  }
  return performance.now() - t;
}
const timings = [[], []];
for (let i = 0; i < 12; i++) for (const k of [i % 2, 1 - (i % 2)]) timings[k].push(timed(mods[k]));
const median = (a) => {
  const s = [...a].sort((a, b) => a - b);
  return (s[5] + s[6]) / 2;
};
console.log(
  JSON.stringify({
    cases: cases.length,
    logical,
    oldReused,
    newReused,
    oldFresh: logical - oldReused,
    newFresh: logical - newReused,
    medianMs: timings.map(median),
    timings,
    oldSha: hash(old),
    newSha: hash(next),
  }),
);
