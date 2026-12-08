import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { ResidentDag as Before } from "../src/lib/atlas/.resident-dag-baseline.mjs";
import { ResidentDag as After } from "../src/lib/atlas/resident-dag.mjs";
import { createWasmSim } from "../vendor/omnigenesis/runtime/sim/wasm.js";
const dir = new URL("../public/living-atlas/", import.meta.url),
  read = (n) => new Uint8Array(readFileSync(new URL(n, dir)));
const worldText = new TextDecoder().decode(read("world.json")),
  world = JSON.parse(worldText),
  pin = JSON.parse(readFileSync(new URL("../src/lib/atlas/world-pin.json", import.meta.url)));
const original = {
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
const candidate = {
  ...original,
  wasm: new Uint8Array(
    readFileSync(new URL("../src/lib/atlas/og_sim_component_candidate.wasm", import.meta.url)),
  ),
  expected: {
    ...original.expected,
    wasm: "b2c9430a9ce8ea9059fcc4044009a0a228bb1c2eac9614b8ccfbd3c430339653",
  },
  componentMode: 4,
};
const live = await createWasmSim(
  { world, worldText, gridBytes: original.grid.slice().buffer },
  { verifiedBytes: original.wasm.slice().buffer, seed: world.seed },
);
const t = { kind: "ticks", count: 120 },
  requests = [];
for (const dt of [0, 7, 113, 120]) {
  live.tick(dt);
  const root = { bytes: live.save(), tick: live.tickCount(), hash: live.hash() };
  for (const poi of world.pois.slice(0, 3)) {
    const c = { kind: "call", agent: 1, x: poi.pos[0], z: poi.pos[2] };
    requests.push({
      root,
      branches: [
        [t, t, t, t],
        [c, t, t, t, t],
        [t, c, t, t, t],
        [t, t, c, t, t],
      ],
    });
  }
}
async function run(Impl, limit = 1024, loops = 3) {
  const graph = await Impl.create(candidate, limit, 64 * 1024 * 1024, "state"),
    verifier = await Impl.createVerifier(original, limit);
  const output = [],
    counts = { ticks: 0, verifiedTicks: 0, restores: 0, verifiedRestores: 0, edges: 0 };
  const start = performance.now();
  for (let i = 0; i < loops; i++)
    for (const r of requests) {
      const a = graph.evaluate(r.root, r.branches),
        v = verifier.verify(r.root, r.branches, a.results);
      output.push(a.results);
      counts.ticks += a.work.ticks;
      counts.verifiedTicks += v.freshTicks;
      counts.restores += a.work.restores;
      counts.verifiedRestores += v.restores;
      counts.edges += v.checked;
    }
  return { ms: performance.now() - start, output, counts };
}
const old = await run(Before),
  modern = await run(After);
assert.deepEqual(old.output, modern.output);
const samples = { before: [], after: [] };
for (let i = 0; i < 8; i++)
  for (const [name, Impl] of i % 2
    ? [
        ["after", After],
        ["before", Before],
      ]
    : [
        ["before", Before],
        ["after", After],
      ]) {
    const r = await run(Impl);
    assert.deepEqual(r.output, old.output);
    samples[name].push(r.ms);
  }
const med = (x) => {
  let a = [...x].sort((a, b) => a - b);
  return (a[3] + a[4]) / 2;
};
const r = {
  base: process.env.WARP_BASE,
  requests: requests.length * 3,
  branches: requests.length * 3 * 4,
  exactEdges: modern.counts.edges,
  before: old.counts,
  after: modern.counts,
  samples,
  medianMs: Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, med(v)])),
  scope:
    "actual pinned candidate and original verifier; mixed changed and repeated root requests, graph+verification, excludes initialization, rendering, network and assertions",
};
writeFileSync(process.argv[2], JSON.stringify(r, null, 2) + "\n");
console.log(JSON.stringify(r, null, 2));
