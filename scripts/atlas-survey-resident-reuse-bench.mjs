import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { forecastSurvey as old } from "../src/lib/atlas/.survey-futures-before.ts";
import { createSurveyForecastSession } from "../src/lib/atlas/survey-futures.ts";
import { ResidentTimeline } from "../src/lib/atlas/timeline.ts";
import { AtlasFlight } from "../src/lib/atlas/authority.ts";
import { atlasPin } from "../src/lib/atlas/pin.ts";
import { createWasmSim } from "../vendor/omnigenesis/runtime/sim/wasm.js";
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
const flightBytes = file("src/lib/authority/warp_core.wasm"),
  pack = file("public/living-atlas/world.wfa");
const destinations = atlasPin.destinations.map((d) => ({
  ...d,
  position: [...d.position],
  poi: world.pois.find((p) => p.id.toLowerCase().replaceAll("_", "-") === d.id),
}));
const sim = await createWasmSim(source, { verifiedBytes: source.residentBytes, seed: world.seed }),
  timeline = new ResidentTimeline(sim, destinations);
const flight = await AtlasFlight.create({ flightBytes, pack, destinations });
const requests = [];
for (const dt of [0, 7]) {
  timeline.idle(dt);
  const plan = flight.preview([{ id: "barn", dwell: 1 }]);
  requests.push({
    root: { bytes: sim.save(), tick: timeline.tick, hash: timeline.hash },
    journal: timeline.serialize(),
    flightHistory: flight.serialize(),
    plan,
    flightBytes,
    pack,
  });
}
const originalCompile = WebAssembly.compile,
  originalInstantiate = WebAssembly.instantiate;
let counts;
WebAssembly.compile = async function (...args) {
  const result = await originalCompile.apply(this, args);
  if (WebAssembly.Module.exports(result).some((e) => e.name === "og_create")) counts.compiled++;
  return result;
};
WebAssembly.instantiate = async function (...args) {
  if (
    args[0] instanceof WebAssembly.Module &&
    WebAssembly.Module.exports(args[0]).some((e) => e.name === "og_create")
  )
    counts.instantiated++;
  return originalInstantiate.apply(this, args);
};
async function run(modern) {
  counts = { compiled: 0, instantiated: 0 };
  const start = performance.now();
  const exec = modern ? await createSurveyForecastSession(source) : (x) => old(source, x);
  const result = [];
  for (const r of requests) result.push(await exec(r));
  return { ms: performance.now() - start, counts: { ...counts }, result };
}
try {
  const before = await run(false),
    after = await run(true);
  assert.deepEqual(before.result, after.result);
  assert.deepEqual(before.counts, { compiled: 4, instantiated: 16 });
  assert.deepEqual(after.counts, { compiled: 2, instantiated: 8 });
  const samples = { before: [], after: [] };
  for (let i = 0; i < 4; i++)
    for (const [name, modern] of i % 2
      ? [
          ["after", true],
          ["before", false],
        ]
      : [
          ["before", false],
          ["after", true],
        ]) {
      const r = await run(modern);
      assert.deepEqual(r.result, before.result);
      samples[name].push(r.ms);
    }
  const med = (x) => {
    const a = [...x].sort((a, b) => a - b);
    return (a[1] + a[2]) / 2;
  };
  const receipt = {
    base: process.env.WARP_BASE,
    requests: requests.length,
    alternatives: requests.length * 3,
    exactBoundaries: after.result.reduce((a, b) => a + b.exactBoundaries, 0),
    before: before.counts,
    after: after.counts,
    samples,
    medianMs: Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, med(v)])),
    scope:
      "actual existing joint forecast, original/candidate WASM, two authored single-stop roots; includes session setup, source pin checks, private flight replay, all resident replay/verification and terminal observations; no network/rendering; instrumentation counts resident WebAssembly.compile/instantiate only",
  };
  writeFileSync(process.argv[2], JSON.stringify(receipt, null, 2) + "\n");
  console.log(JSON.stringify(receipt));
} finally {
  WebAssembly.compile = originalCompile;
  WebAssembly.instantiate = originalInstantiate;
}
