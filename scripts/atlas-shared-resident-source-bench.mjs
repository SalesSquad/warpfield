import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { createResidentForecastSession as oldResident } from "../src/lib/atlas/.resident-futures-before.ts";
import { createSurveyForecastSession as oldSurvey } from "../src/lib/atlas/.survey-futures-before.ts";
import {
  prepareResidentExecution,
  createPreparedResidentForecastSession,
} from "../src/lib/atlas/resident-futures.ts";
import { createPreparedSurveyForecastSession } from "../src/lib/atlas/survey-futures.ts";
import { AtlasFlight } from "../src/lib/atlas/authority.ts";
import { ResidentTimeline } from "../src/lib/atlas/timeline.ts";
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
const live = await createWasmSim(source, { verifiedBytes: source.residentBytes, seed: world.seed }),
  timeline = new ResidentTimeline(live, destinations);
const flight = await AtlasFlight.create({ flightBytes, pack, destinations });
const actor = live.snapshot().agents.find((v) => v.kind === "villager"),
  target = { id: destinations[0].id, pos: destinations[0].poi.pos };
const requests = [];
for (const dt of [0, 7]) {
  timeline.idle(dt);
  const plan = flight.preview([{ id: "barn", dwell: 1 }]);
  requests.push({
    root: { bytes: live.save(), tick: timeline.tick, hash: timeline.hash },
    journal: timeline.serialize(),
    flightHistory: flight.serialize(),
    plan,
    flightBytes,
    pack,
  });
}
const unchanged = live.save(),
  compile = WebAssembly.compile;
let compiled = 0;
WebAssembly.compile = async function (...args) {
  const result = await compile.apply(this, args);
  if (WebAssembly.Module.exports(result).some((e) => e.name === "og_create")) compiled++;
  return result;
};
async function run(shared) {
  compiled = 0;
  let start = performance.now();
  const prepared = shared ? await prepareResidentExecution(source) : null;
  const resident = async (adaptive) =>
    shared
      ? createPreparedResidentForecastSession(prepared, { adaptive })
      : oldResident(source, { adaptive });
  const survey = shared ? createPreparedSurveyForecastSession(prepared) : await oldSurvey(source);
  const results = [];
  results.push(await survey(requests[0]));
  results.push((await resident(false))(requests[0].root, actor.id, target).alternatives);
  results.push((await resident(true))(requests[1].root, actor.id, target).alternatives);
  results.push((await resident(false))(requests[1].root, actor.id, target).alternatives);
  results.push(await survey(requests[1]));
  return { ms: performance.now() - start, compiles: compiled, results };
}
try {
  const before = await run(false),
    after = await run(true);
  assert.deepEqual(before.results, after.results);
  assert.equal(before.compiles, 12);
  assert.equal(after.compiles, 2);
  const samples = { before: [], after: [] };
  for (let i = 0; i < 4; i++)
    for (const [name, shared] of i % 2
      ? [
          ["after", true],
          ["before", false],
        ]
      : [
          ["before", false],
          ["after", true],
        ]) {
      const r = await run(shared);
      assert.deepEqual(r.results, before.results);
      assert.equal(r.compiles, shared ? 2 : 12);
      samples[name].push(r.ms);
    }
  assert.deepEqual(live.save(), unchanged);
  const median = (x) => {
    const a = [...x].sort((a, b) => a - b);
    return (a[1] + a[2]) / 2;
  };
  const receipt = {
    base: process.env.WARP_BASE,
    requests: 5,
    exactAlternatives: 18,
    compiles: { before: before.compiles, after: after.compiles },
    samples,
    medianMs: Object.fromEntries(Object.entries(samples).map(([k, v]) => [k, median(v)])),
    scope:
      "actual existing original and candidate resident CPU WASM, survey twice plus normal/adaptive/normal resident mode changes, includes factory compilation, full private execution, verification, terminal observations; excludes network and rendering. Four alternating paired trials. No GPU or production-wide latency claim.",
  };
  writeFileSync(process.argv[2], JSON.stringify(receipt, null, 2) + "\n");
  console.log(JSON.stringify(receipt));
} finally {
  WebAssembly.compile = compile;
}
