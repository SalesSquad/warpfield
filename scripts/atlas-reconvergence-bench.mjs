import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import pin from "../src/lib/atlas/world-pin.json" with { type: "json" };
const hash = (b) => createHash("sha256").update(b).digest("hex");
const old = readFileSync(process.argv[2]),
  next = readFileSync("src/lib/authority/warp_core.wasm"),
  pack = readFileSync("public/living-atlas/world.wfa");
assert.ok(
  [
    "1247e0b06c5a75fb0c8f257b1ab8acc5e5ae5f952c47be2c732ca8a7ea48aebb",
    "abce931e9e0f7164470480c95d2ca5d439595b1c08ed98ccb1efc62e2dd4014c",
  ].includes(hash(old)),
);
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
function compile(a, r) {
  assert.equal(a.wf_atlas_program_begin(), 1);
  for (const [i, d] of r) assert.equal(a.wf_atlas_program_add(i, d), 1);
  assert.equal(a.wf_atlas_program_finalize(), 1);
}
function receipt(a, r) {
  const fields = [0, 1, 2, 3, 4, 8].map((i) => a.wf_atlas_get(i).toString());
  const points = Array.from({ length: Number(fields[3]) }, (_, i) =>
    [0, 1, 2].map((j) => a.wf_atlas_waypoint(i, j).toString()),
  );
  const visits = r.map((_, i) => [0, 1].map((j) => a.wf_atlas_visit(i, j).toString()));
  return { fields, points, visits, reused: Number(a.wf_atlas_get(10)) };
}
const routes = [
  [0, 1, 2],
  [0, 3, 4],
  [0, 1, 3],
  [5, 6, 7],
];
const cases = Array.from({ length: 80 }, (_, i) => ({
  route: routes[i % 4],
  cut: 1 + (Math.floor(i / 4) % 2),
  delay: (i * 17) % 137,
  dwell: 1 + ((i * 29) % 480),
}));
function prepare(m, c) {
  const a = create(m),
    seed = c.route.map((i) => [i, 3]);
  compile(a, seed);
  const cut = Number(a.wf_atlas_visit(c.cut - 1, 1));
  assert.equal(a.wf_atlas_commit(a.wf_atlas_get(1), a.wf_atlas_get(2)), 1);
  for (let i = 0; i < cut; i++) assert.equal(a.wf_atlas_step(), 1);
  a.wf_atlas_cancel();
  for (let i = 0; i < c.delay; i++) assert.equal(a.wf_step(0, 0, 0, 0), 1);
  return [a, c.route.slice(c.cut).map((id, i) => [id, 1 + ((c.dwell + i * 7 - 1) % 480)])];
}
let logical = 0,
  oldReused = 0,
  newReused = 0,
  live = 0;
for (const c of cases) {
  const [a, r] = prepare(mods[0], c),
    [b] = prepare(mods[1], c);
  assert.equal(a.wf_get(10), b.wf_get(10));
  const start = a.wf_get(10);
  compile(a, r);
  compile(b, r);
  const { reused: x, ...p } = receipt(a, r),
    { reused: y, ...q } = receipt(b, r);
  assert.deepEqual(p, q);
  assert.equal(a.wf_get(10), start);
  assert.equal(b.wf_get(10), start);
  logical += Number(p.fields[4]);
  oldReused += x;
  newReused += y;
  assert.equal(y, Number(q.fields[4]));
  if (live < 8) {
    for (const z of [a, b]) {
      assert.equal(z.wf_atlas_commit(z.wf_atlas_get(1), z.wf_atlas_get(2)), 1);
      for (let i = 0; i < Number(p.fields[0]); i++) assert.equal(z.wf_atlas_step(), 1);
      assert.equal(z.wf_atlas_get(7), 1n);
    }
    assert.equal(a.wf_get(10), b.wf_get(10));
    live++;
  }
}
const timings = [[], []];
for (let run = 0; run < 8; run++) {
  const sums = [0, 0];
  for (const c of cases)
    for (const k of [run % 2, 1 - (run % 2)]) {
      const [a, r] = prepare(mods[k], c);
      const t = performance.now();
      compile(a, r);
      sums[k] += performance.now() - t;
    }
  for (let k = 0; k < 2; k++) timings[k].push(sums[k]);
}
const median = (a) => {
  const s = [...a].sort((a, b) => a - b);
  return (s[3] + s[4]) / 2;
};
console.log(
  JSON.stringify(
    {
      cases: cases.length,
      live,
      logical,
      oldReused,
      newReused,
      oldFresh: logical - oldReused,
      newFresh: logical - newReused,
      medianMs: timings.map(median),
      timings,
      oldSha: hash(old),
      newSha: hash(next),
      scope:
        "candidate finalization only; world/seed/initial executed segment excluded; full authority replay included",
    },
    null,
    2,
  ),
);
