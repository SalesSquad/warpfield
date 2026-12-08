import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { ResidentDag } from "../../src/lib/atlas/resident-dag.mjs";
import { createWasmSim } from "../../vendor/omnigenesis/runtime/sim/wasm.js";
const dir = new URL("../../public/living-atlas/", import.meta.url);
const read = (n) => new Uint8Array(readFileSync(new URL(n, dir)));
const worldText = new TextDecoder().decode(read("world.json")),
  world = JSON.parse(worldText);
const pin = JSON.parse(
  readFileSync(new URL("../../src/lib/atlas/world-pin.json", import.meta.url)),
);
const source = {
  wasm: read("og_sim.wasm"),
  grid: read("grid.bin"),
  worldText,
  seed: world.seed,
  expected: {
    wasm: "75548b81ff79fbefe17a899cb29ea0bb1e6efd6728ae45d8e3c44b4905d2e53e",
    grid: pin.gridSha256,
    world: pin.worldManifestSha256,
  },
};
const direct = await createWasmSim(
  { world, worldText, gridBytes: source.grid.slice().buffer },
  { verifiedBytes: source.wasm.slice().buffer, seed: world.seed },
);
const root = () => ({ bytes: direct.save(), tick: direct.tickCount(), hash: direct.hash() });
const initial = root();
direct.tick(120);
const advanced = root();
assert.ok(direct.restore(initial.bytes));
assert.ok(direct.command({ cmd: "set_weather", kind: "rain" }).ok);
const changed = root();
const t = (count) => ({ kind: "ticks", count });
const b = Array.from({ length: 24 }, (_, i) => [
  { kind: "call", agent: 3, x: (i % 6) * 3 - 9, z: Math.floor(i / 6) * 3 - 6 },
  t(120),
  t(120),
]);
const first = [...b.map((x) => [t(120), ...x]), ...b.map((x) => [t(60), t(60), ...x])];
const edit = structuredClone(b);
edit[7][0].x = 16;
const requests = [
  { name: "converging histories", root: initial, branches: first },
  { name: "advanced exact root", root: advanced, branches: b },
  { name: "one changed branch", root: advanced, branches: edit },
  { name: "different queued weather", root: changed, branches: first },
  { name: "return to previous root", root: advanced, branches: b },
];
const create = (mode) =>
  ResidentDag.create(
    source,
    mode === "dense" ? 0 : 1024,
    64 * 1024 * 1024,
    mode === "state" ? "state" : "prefix",
  );
async function run(mode, expected, verify = false) {
  const e = await create(mode),
    oracle = verify === "full" ? await create("dense") : null,
    certificate = verify === "edge" ? await ResidentDag.createVerifier(source) : null,
    work = [],
    results = [],
    verification = [];
  const start = performance.now();
  for (const r of requests) {
    const a = e.evaluate(r.root, r.branches);
    if (oracle) assert.deepEqual(a.results, oracle.evaluate(r.root, r.branches).results);
    if (certificate) verification.push(certificate.verify(r.root, r.branches, a.results));
    work.push(a.work);
    results.push(a.results);
  }
  const ms = performance.now() - start;
  if (expected) assert.deepEqual(results, expected);
  return { ms, work, results, size: e.size, verification, verifierSize: certificate?.size };
}
const baseline = await run("dense"),
  prefix = await run("prefix", baseline.results),
  state = await run("state", baseline.results);
assert.equal(state.work[1].ticks, 0);
assert.equal(state.work[1].rootReused, true);
assert.equal(state.work[2].ticks, 240);
assert.equal(state.work[4].ticks, 0);
assert.ok(state.work[0].stateJoins > 0);
assert.equal(state.work[3].rootReused, false);
let exactStates = 0,
  exactBytes = 0;
for (let i = 0; i < requests.length; i++) {
  const r = requests[i];
  for (let j = 0; j < r.branches.length; j++) {
    assert.ok(direct.restore(r.root.bytes));
    const trace = state.results[i][j].trace;
    for (let k = 0; k < r.branches[j].length; k++) {
      const ev = r.branches[j][k];
      if (ev.kind === "ticks") direct.tick(ev.count);
      else assert.ok(direct.command({ cmd: "call", agent: ev.agent, x: ev.x, z: ev.z }).ok);
      assert.deepEqual(direct.save(), trace[k].bytes);
      assert.equal(direct.hash(), trace[k].receipt.hash);
      assert.equal(direct.tickCount(), trace[k].receipt.tick);
      exactStates++;
      exactBytes += trace[k].bytes.length;
    }
  }
}
const certified = await run("state", baseline.results, "edge");
const timing = {
  dense: [],
  prefix: [],
  state: [],
  prefixVerified: [],
  stateVerified: [],
  stateCertified: [],
};
for (let i = 0; i < 8; i++) {
  const modes = ["dense", "prefix", "state", "prefixVerified", "stateVerified", "stateCertified"];
  for (let j = 0; j < modes.length; j++) {
    const mode = modes[(i + j) % modes.length],
      verified = mode.endsWith("Verified") ? "full" : mode.endsWith("Certified") ? "edge" : false,
      route = mode.replace("Verified", "").replace("Certified", "");
    const r = await run(route, baseline.results, verified);
    timing[mode].push(r.ms);
  }
}
const median = (v) => {
  const a = [...v].sort((a, b) => a - b);
  return (a[3] + a[4]) / 2;
};
const work = Object.fromEntries(
  [
    ["dense", baseline],
    ["prefix", prefix],
    ["state", state],
  ].map(([k, r]) => [
    k,
    {
      requests: r.work,
      totals: {
        ticks: r.work.reduce((a, b) => a + b.ticks, 0),
        commands: r.work.reduce((a, b) => a + b.commands, 0),
        stateJoins: r.work.reduce((a, b) => a + b.stateJoins, 0),
      },
      size: r.size,
    },
  ]),
);
const receipt = {
  schema: "warpfield.causal-reality/v1",
  sourceSha: process.env.WARP_SOURCE_SHA ?? null,
  source: source.expected,
  requests: requests.map((r) => ({
    name: r.name,
    tick: r.root.tick,
    hash: r.root.hash,
    branches: r.branches.length,
  })),
  exactStates,
  exactBytes,
  verification: certified.verification,
  verifierSize: certified.verifierSize,
  work,
  timing,
  medianMs: Object.fromEntries(Object.entries(timing).map(([k, v]) => [k, median(v)])),
  scope:
    "Original pinned resident WASM, synthetic branch workload, exact state graph versus dense and prior prefix. Verified routes include uncached full replay and result comparison; excludes factory creation and post-run assertions.",
};
writeFileSync(process.argv[2], JSON.stringify(receipt, null, 2) + "\n");
console.log(
  JSON.stringify(
    {
      exactStates,
      exactBytes,
      work,
      verification: certified.verification,
      medianMs: receipt.medianMs,
    },
    null,
    2,
  ),
);
