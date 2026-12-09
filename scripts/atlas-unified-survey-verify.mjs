import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { AtlasFlight } from "../src/lib/atlas/authority.ts";
import { createSurveyForecastSession as before } from "../src/lib/atlas/.survey-futures-before.ts";
import { createSurveyForecastSession as after } from "../src/lib/atlas/survey-futures.ts";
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
const oldBytes = Uint8Array.from(readFileSync(process.argv[2])).buffer,
  oldHash = createHash("sha256").update(new Uint8Array(oldBytes)).digest("hex");
assert.equal(oldHash, "f73a1d4879dc1feb9519d6b60857b9f0505766aa76837e8d71c5bcc7f45373e7");
const destinations = atlasPin.destinations.map((d) => ({
  ...d,
  position: [...d.position],
  poi: world.pois.find((p) => p.id.toLowerCase().replaceAll("_", "-") === d.id),
}));
const oldFlight = await AtlasFlight.create({ flightBytes: oldBytes, pack, destinations }),
  newFlight = await AtlasFlight.create({ flightBytes, pack, destinations });
const route = [
  { id: "barn", dwell: 1 },
  { id: "berries-1", dwell: 3 },
  { id: "berries-2", dwell: 3 },
];
const p = oldFlight.preview(route),
  q = newFlight.preview(route);
assert.deepEqual(p, q);
oldFlight.approve(p.id);
newFlight.approve(q.id);
let exactTicks = 0;
while (oldFlight.running) {
  oldFlight.advance(1);
  newFlight.advance(1);
  assert.deepEqual(oldFlight.pose(), newFlight.pose());
  exactTicks++;
}
const prior = JSON.parse(oldFlight.serialize());
prior.flightSha256 = oldHash;
for (const r of prior.receipts) r.flightSha256 = oldHash;
const replay = await AtlasFlight.create({ flightBytes, pack, destinations });
replay.restore(JSON.stringify(prior));
assert.equal(replay.pose().digest, oldFlight.pose().digest);
assert.deepEqual(replay.history(), prior.receipts);
const live = await createWasmSim(source, { verifiedBytes: source.residentBytes, seed: world.seed }),
  timeline = new ResidentTimeline(live, destinations);
const flight = await AtlasFlight.create({ flightBytes, pack, destinations }),
  requests = [];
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
const compile = WebAssembly.compile;
let calls;
WebAssembly.compile = async function (...args) {
  const result = await compile.apply(this, args);
  const isFlight = WebAssembly.Module.exports(result).some((e) => e.name === "wf_atlas_install");
  if (isFlight) calls++;
  return result;
};
async function run(factory) {
  calls = 0;
  const exec = await factory(source),
    results = [];
  for (const r of requests) results.push(await exec(r));
  return { compiles: calls, results };
}
try {
  const a = await run(before),
    b = await run(after);
  assert.deepEqual(a.results, b.results);
  assert.equal(a.compiles, 2);
  assert.equal(b.compiles, 1);
  const receipt = {
    base: process.env.WARP_BASE,
    oldFlightSha256: oldHash,
    newFlightSha256: atlasPin.flightSha256,
    exactFlightTicks: exactTicks,
    legacyReceiptsReplayed: prior.receipts.length,
    exactFlightEnd: oldFlight.pose().digest,
    requests: requests.length,
    exactAlternatives: requests.length * 3,
    exactBoundaries: b.results.reduce((n, r) => n + r.exactBoundaries, 0),
    flightCompiles: { before: a.compiles, after: b.compiles },
    scope:
      "Actual old/new pinned flight WASM, per-tick pose/digest parity and prior receipt reconstruction; existing #35 vs new survey session logic using identical new WASM assets; compile counts only, no latency claim.",
  };
  writeFileSync(process.argv[3], JSON.stringify(receipt, null, 2) + "\n");
  console.log(JSON.stringify(receipt));
} finally {
  WebAssembly.compile = compile;
}
