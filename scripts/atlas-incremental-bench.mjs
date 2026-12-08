import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { AtlasFlight, digestHex } from "../src/lib/atlas/authority.ts";
import { atlasPin } from "../src/lib/atlas/pin.ts";
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const legacy = "b529a8e66c8b4cc65785bdf79a7d6af5b5c2a8e2968159db2a532ce50bfc6f5f";
const oldBytes = readFileSync(process.argv[2]);
const newBytes = readFileSync("src/lib/authority/warp_core.wasm");
const pack = readFileSync("public/living-atlas/world.wfa");
assert.equal(sha(oldBytes), legacy);
assert.equal(sha(newBytes), atlasPin.flightSha256);
assert.equal(sha(pack), atlasPin.packSha256);
const oldModule = await WebAssembly.compile(oldBytes);
const newModule = await WebAssembly.compile(newBytes);
function create(module) {
  const a = new WebAssembly.Instance(module, {}).exports;
  assert.equal(a.wf_init(), 1);
  assert.equal(a.wf_atlas_load_begin(pack.length), 1);
  for (let i = 0; i < pack.length; i++) assert.equal(a.wf_atlas_load_byte(i, pack[i]), 1);
  assert.equal(a.wf_atlas_install(), 1);
  return a;
}
const first = [
  [0, 3],
  [1, 3],
  [2, 3],
];
const cases = Array.from({ length: atlasPin.destinations.length }, (_, i) => [
  [0, 3],
  [1, 3],
  [i, 3],
]);
cases.push(
  [[0, 3]],
  [
    [0, 3],
    [1, 3],
    [2, 4],
  ],
  [
    [0, 4],
    [1, 3],
    [2, 3],
  ],
);
function preview(a, req, candidate) {
  assert.equal(a.wf_atlas_program_begin(), 1);
  for (const [i, d] of req) assert.equal(a.wf_atlas_program_add(i, d), 1);
  assert.equal(a.wf_atlas_program_finalize(), 1);
  const fields = [0, 1, 2, 3, 4, 8].map((i) => a.wf_atlas_get(i).toString());
  const points = Array.from({ length: Number(fields[3]) }, (_, i) =>
    [0, 1, 2].map((j) => Number(a.wf_atlas_waypoint(i, j))),
  );
  const visits = req.map((_, i) => [0, 1].map((j) => Number(a.wf_atlas_visit(i, j))));
  const reused = candidate ? Number(a.wf_atlas_get(10)) : 0;
  return { fields, points, visits, reused };
}
const old = create(oldModule),
  current = create(newModule);
preview(old, first, false);
preview(current, first, true);
let logical = 0,
  avoided = 0;
for (const r of cases) {
  const a = preview(old, r, false),
    b = preview(current, r, true);
  const { reused, ...x } = b;
  assert.deepEqual(x, { fields: a.fields, points: a.points, visits: a.visits });
  logical += Number(b.fields[4]);
  avoided += reused;
}
assert.ok(avoided > 0);
const run = (module, candidate) => {
  const a = create(module);
  preview(a, first, candidate);
  const start = performance.now();
  for (const r of cases) preview(a, r, candidate);
  return performance.now() - start;
};
const timings = [[], []];
for (let i = 0; i < 12; i++)
  for (const mode of [i % 2, 1 - (i % 2)])
    timings[mode].push(run(mode ? newModule : oldModule, Boolean(mode)));
const a = create(oldModule);
const plan = preview(a, first, false);
const start = digestHex(a.wf_atlas_get(1)),
  end = digestHex(a.wf_atlas_get(2));
assert.equal(a.wf_atlas_commit(a.wf_atlas_get(1), a.wf_atlas_get(2)), 1);
for (let i = 0; i < Number(plan.fields[0]); i++) assert.equal(a.wf_atlas_step(), 1);
assert.equal(digestHex(a.wf_get(10)), end);
const visits = first.map(([i, dwell]) => ({ id: atlasPin.destinations[i].id, dwell }));
const receipt = {
  schema: "warpfield.atlas.mission/v1",
  id: "mission-1",
  packageId: atlasPin.packageId,
  packSha256: atlasPin.packSha256,
  flightSha256: legacy,
  visits,
  start,
  plannedEnd: end,
  actualEnd: end,
  plannedTicks: Number(plan.fields[0]),
  executedTicks: Number(plan.fields[0]),
  completedVisits: visits.map((v) => v.id),
  status: "verified",
};
const actual = await AtlasFlight.create({
  flightBytes: Uint8Array.from(newBytes).buffer,
  pack: Uint8Array.from(pack).buffer,
  destinations: atlasPin.destinations.map((d) => ({
    ...d,
    poi: { id: d.id, kind: "unused", pos: [0, 0, 0], region: 0, node: "unused" },
  })),
});
actual.restore(
  JSON.stringify({
    schema: "warpfield.atlas.history/v1",
    packageId: atlasPin.packageId,
    flightSha256: legacy,
    receipts: [receipt],
  }),
);
assert.equal(actual.pose().digest, end);
assert.deepEqual(actual.history(), [receipt]);
const median = (xs) => {
  const a = [...xs].sort((a, b) => a - b);
  return (a[5] + a[6]) / 2;
};
console.log(
  JSON.stringify(
    {
      cases: cases.length,
      logical,
      avoided,
      medianMs: timings.map(median),
      timings,
      legacyFlightEnd: end,
      oldSha: sha(oldBytes),
      newSha: sha(newBytes),
    },
    null,
    2,
  ),
);
