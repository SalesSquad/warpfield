import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { createResidentForecastSession } from "../src/lib/atlas/resident-futures.ts";
import { createWasmSim } from "../vendor/omnigenesis/runtime/sim/wasm.js";
import { atlasPin } from "../src/lib/atlas/pin.ts";
const file = (p) => Uint8Array.from(readFileSync(new URL("../" + p, import.meta.url))).buffer;
const worldText = new TextDecoder().decode(file("public/living-atlas/world.json")),
  world = JSON.parse(worldText);
const source = {
  world,
  worldText,
  gridBytes: file("public/living-atlas/grid.bin"),
  residentBytes: file("public/living-atlas/og_sim.wasm"),
  componentBytes: file("src/lib/atlas/og_sim_component_candidate.wasm"),
};
const live = await createWasmSim(source, { verifiedBytes: source.residentBytes, seed: world.seed });
const actor = live.snapshot().agents.find((v) => v.kind === "villager"),
  requests = [];
for (const dt of [0, 7, 113, 120]) {
  live.tick(dt);
  const root = { bytes: live.save(), tick: live.tickCount(), hash: live.hash() };
  for (const d of atlasPin.destinations.slice(0, 3)) {
    const poi = world.pois.find((p) => p.id.toLowerCase().replaceAll("_", "-") === d.id);
    requests.push({ root, agent: actor.id, destination: { id: d.id, pos: poi.pos } });
  }
}
const unchanged = live.save(),
  hash = live.hash();
async function run(adaptive) {
  const started = performance.now(),
    forecast = await createResidentForecastSession(source, { adaptive });
  const initMs = performance.now() - started,
    rows = [],
    alternatives = [];
  const start = performance.now();
  for (const r of requests) {
    const before = performance.now(),
      f = forecast(r.root, r.agent, r.destination);
    rows.push({
      ms: performance.now() - before,
      tick: r.root.tick,
      route: f.predictionEngine,
      selection: f.kernelSelection ?? null,
      pair: f.pairedTiming ?? null,
    });
    alternatives.push(f.alternatives);
  }
  return { initMs, ms: performance.now() - start, rows, alternatives };
}
const fixed = await run(false),
  auto = await run(true);
assert.deepEqual(auto.alternatives, fixed.alternatives);
const trials = [];
for (let i = 0; i < 6; i++) {
  const pair = {};
  for (const [name, adaptive] of i % 2
    ? [
        ["adaptive", true],
        ["fixed", false],
      ]
    : [
        ["fixed", false],
        ["adaptive", true],
      ]) {
    const r = await run(adaptive);
    assert.deepEqual(r.alternatives, fixed.alternatives);
    const { alternatives: _alternatives, ...metrics } = r;
    pair[name] = metrics;
  }
  trials.push(pair);
}
assert.equal(live.hash(), hash);
assert.deepEqual(live.save(), unchanged);
const median = (x) => {
  const a = [...x].sort((a, b) => a - b);
  return (a[2] + a[3]) / 2;
};
const receipt = {
  base: process.env.WARP_BASE,
  requests: requests.length,
  alternatives: requests.length * 4,
  pairedTrials: trials.length,
  exact: true,
  medianMs: {
    fixed: median(trials.map((t) => t.fixed.ms)),
    adaptive: median(trials.map((t) => t.adaptive.ms)),
    fixedInit: median(trials.map((t) => t.fixed.initMs)),
    adaptiveInit: median(trials.map((t) => t.adaptive.initMs)),
  },
  selected: trials.map((t) => t.adaptive.rows.at(-1).selection),
  trials,
  scope:
    "actual pinned CPU WASM, 12 authored requests per session, alternating paired trials, includes predictor calibration, verification and terminal projection, excludes setup (separately measured), rendering and network; no GPU or generalization claim",
};
writeFileSync(process.argv[2], JSON.stringify(receipt, null, 2) + "\n");
console.log(JSON.stringify({ ...receipt, trials: undefined }));
