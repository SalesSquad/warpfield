import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { createResidentForecastSession } from "../../src/lib/atlas/resident-futures.ts";
import { createWasmSim } from "../../vendor/omnigenesis/runtime/sim/wasm.js";
const file = (n) => Uint8Array.from(readFileSync(new URL("../../" + n, import.meta.url))).buffer;
const worldText = new TextDecoder().decode(file("public/living-atlas/world.json")),
  world = JSON.parse(worldText);
const source = {
  worldText,
  world,
  gridBytes: file("public/living-atlas/grid.bin"),
  residentBytes: file("public/living-atlas/og_sim.wasm"),
};
const candidate = {
  ...source,
  componentBytes: file("src/lib/atlas/og_sim_component_candidate.wasm"),
};
const sim = await createWasmSim(
  { world, worldText, gridBytes: source.gridBytes },
  { verifiedBytes: source.residentBytes, seed: world.seed },
);
const requests = [];
const actor = sim.snapshot().agents.find((x) => x.kind === "villager").id;
for (const ticks of [0, 7, 113, 120]) {
  sim.tick(ticks);
  const root = { bytes: sim.save(), tick: sim.tickCount(), hash: sim.hash() };
  for (const poi of world.pois.slice(0, 3))
    requests.push({
      root,
      actor,
      target: { id: poi.id.toLowerCase().replaceAll("_", "-"), pos: poi.pos },
    });
}
async function run(input) {
  const init = performance.now();
  const forecast = await createResidentForecastSession(input);
  const initMs = performance.now() - init;
  let pathsFresh = 0,
    pathsReused = 0;
  const t = performance.now();
  const outputs = requests.map((r) => {
    const a = forecast(r.root, r.actor, r.target);
    pathsFresh += a.pathsFresh;
    pathsReused += a.pathsReused;
    return a.alternatives;
  });
  return { ms: performance.now() - t, initMs, outputs, pathsFresh, pathsReused };
}
const baseline = await run(source),
  optimized = await run(candidate);
assert.deepEqual(baseline.outputs, optimized.outputs);
const timing = { original: [], component: [] },
  initialization = { original: [], component: [] };
for (let i = 0; i < 8; i++) {
  for (const [name, input] of i % 2
    ? [
        ["component", candidate],
        ["original", source],
      ]
    : [
        ["original", source],
        ["component", candidate],
      ]) {
    const r = await run(input);
    assert.deepEqual(r.outputs, baseline.outputs);
    timing[name].push(r.ms);
    initialization[name].push(r.initMs);
  }
}
const med = (x) => {
  let a = [...x].sort((a, b) => a - b);
  return (a[3] + a[4]) / 2;
};
const result = {
  schema: "warpfield.component-product/v1",
  sourceSha: process.env.WARP_SOURCE_SHA ?? null,
  requests: requests.length,
  alternatives: requests.length * 4,
  exact: true,
  pathsFresh: optimized.pathsFresh,
  pathsReused: optimized.pathsReused,
  timing,
  initialization,
  medianMs: Object.fromEntries(Object.entries(timing).map(([k, v]) => [k, med(v)])),
  initializationMedianMs: Object.fromEntries(
    Object.entries(initialization).map(([k, v]) => [k, med(v)]),
  ),
  scope:
    "Actual forecastResident session with isolated graph and original verifier; original vs candidate prediction only. Synthetic root/target requests, includes verification and terminal projection, excludes session setup reported separately and network.",
};
writeFileSync(process.argv[2], JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
