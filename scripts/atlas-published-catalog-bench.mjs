import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import pin from "../src/lib/atlas/world-pin.json" with { type: "json" };
import cases from "../crates/warp-wasm/src/atlas_runtime/catalog-cases.json" with { type: "json" };
const hash = (x) => createHash("sha256").update(x).digest("hex");
const pack = readFileSync("public/living-atlas/world.wfa");
const old = readFileSync(process.argv[2]),
  next = readFileSync("src/lib/authority/warp_core.wasm");
assert.equal(hash(old), "ba6253fc8b40e87860bebda76870dd9decbe0699ffdee6f8aeaf53a4bc029ceb");
assert.equal(hash(pack), pin.packSha256);
assert.equal(hash(next), pin.flightSha256);
const modules = await Promise.all([old, next].map((b) => WebAssembly.compile(b)));
function create(m) {
  const a = new WebAssembly.Instance(m, {}).exports;
  assert.equal(a.wf_init(), 1);
  assert.equal(a.wf_atlas_load_begin(pack.length), 1);
  for (let i = 0; i < pack.length; i++) assert.equal(a.wf_atlas_load_byte(i, pack[i]), 1);
  assert.equal(a.wf_atlas_install(), 1);
  return a;
}
function plan(a, id, dwell) {
  assert.equal(a.wf_atlas_program_begin(), 1);
  assert.equal(a.wf_atlas_program_add(id, dwell), 1);
  assert.equal(a.wf_atlas_program_finalize(), 1);
}
function execute(a) {
  assert.equal(a.wf_atlas_commit(a.wf_atlas_get(1), a.wf_atlas_get(2)), 1);
  for (let i = 0; i < Number(a.wf_atlas_get(0)); i++) assert.equal(a.wf_atlas_step(), 1);
  assert.equal(a.wf_atlas_get(7), 1n);
}
function prep(m, c, on) {
  const a = create(m);
  for (const id of c.prefix) {
    plan(a, id, 1);
    execute(a);
  }
  // V5 catalog can be loaded after arbitrary exact live-state history.
  if (on) {
    const before = a.wf_get(10);
    assert.equal(a.wf_atlas_enable_catalog(), cases.length);
    assert.equal(a.wf_get(10), before);
  }
  return a;
}
function receipt(a) {
  return {
    fields: [0, 1, 2, 3, 4, 8].map((i) => a.wf_atlas_get(i).toString()),
    trace: Array.from({ length: Number(a.wf_atlas_get(3)) }, (_, i) =>
      [0, 1, 2].map((j) => a.wf_atlas_waypoint(i, j).toString()),
    ),
    visit: [0, 1].map((j) => a.wf_atlas_visit(0, j).toString()),
  };
}
let logical = 0,
  oldReused = 0,
  newReused = 0,
  comparisons = 0,
  execution = 0;
for (const c of cases)
  for (const dwell of [1, 17, 480]) {
    const a = prep(modules[0], c, false),
      b = prep(modules[1], c, true);
    assert.equal(a.wf_get(10), b.wf_get(10));
    const start = a.wf_get(10);
    plan(a, c.destination, dwell);
    plan(b, c.destination, dwell);
    assert.deepEqual(receipt(a), receipt(b));
    assert.equal(a.wf_get(10), start);
    assert.equal(b.wf_get(10), start);
    logical += Number(a.wf_atlas_get(4));
    oldReused += Number(a.wf_atlas_get(10));
    newReused += Number(b.wf_atlas_get(10));
    assert.equal(b.wf_atlas_get(10), b.wf_atlas_get(4));
    assert.equal(b.wf_atlas_get(11), 1n);
    comparisons++;
    if (dwell === 17) {
      execute(a);
      execute(b);
      assert.equal(a.wf_get(10), b.wf_get(10));
      execution++;
    }
  }
// All initial-state destinations, actual fresh instance per case. Include catalog load
// in measured elapsed time; pack admission excluded identically in both arms.
const roots = cases.filter((c) => c.prefix.length === 0),
  timings = [[], []];
for (let run = 0; run < 8; run++) {
  const sums = [0, 0];
  for (const c of roots)
    for (const k of [run % 2, 1 - (run % 2)]) {
      const a = create(modules[k]);
      const t = performance.now();
      if (k) assert.equal(a.wf_atlas_enable_catalog(), cases.length);
      plan(a, c.destination, 17);
      sums[k] += performance.now() - t;
    }
  for (let k = 0; k < 2; k++) timings[k].push(sums[k]);
}
const median = (a) => {
  const s = [...a].sort((a, b) => a - b);
  return (s[3] + s[4]) / 2;
};
// Wrong pack with valid syntax: catalog must not admit it even if destination count differs.
const other = Buffer.from(pack);
other[8] ^= 1; // valid pack with changed source identity, same collision geometry
const f = create(modules[1]);
assert.equal(f.wf_atlas_enable_catalog(), cases.length);
assert.equal(f.wf_init(), 1);
assert.equal(f.wf_atlas_enable_catalog(), 0);
assert.equal(f.wf_atlas_load_begin(other.length), 1);
for (let i = 0; i < other.length; i++) assert.equal(f.wf_atlas_load_byte(i, other[i]), 1);
const installed = f.wf_atlas_install();
assert.equal(installed, 1);
assert.equal(f.wf_atlas_enable_catalog(), 0);
console.log(
  JSON.stringify(
    {
      catalogRecords: cases.length,
      initialDestinations: roots.length,
      comparisons,
      execution,
      logical,
      oldFresh: logical - oldReused,
      newFresh: logical - newReused,
      medianMs: timings.map(median),
      timings,
      oldSha: hash(old),
      newSha: hash(next),
      scope:
        "81 published exact physical states × three dwell values; timing 38 fresh instances, catalog admission included",
    },
    null,
    2,
  ),
);
