import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { createWasmSim } from "../vendor/omnigenesis/runtime/sim/wasm.js";
const candidatePath = process.argv[2];
if (!candidatePath) throw Error("Candidate wasm path required");
const read = (p) => Uint8Array.from(readFileSync(p)).buffer;
const sha = (b) => createHash("sha256").update(new Uint8Array(b)).digest("hex");
const root = new URL("../public/living-atlas/", import.meta.url);
const worldText = new TextDecoder().decode(read(new URL("world.json", root)));
const world = JSON.parse(worldText),
  gridBytes = read(new URL("grid.bin", root));
const baseline = read(new URL("og_sim.wasm", root)),
  candidate = read(candidatePath);
assert.equal(sha(baseline), "75548b81ff79fbefe17a899cb29ea0bb1e6efd6728ae45d8e3c44b4905d2e53e");
const create = (bytes) =>
  createWasmSim({ world, worldText, gridBytes }, { verifiedBytes: bytes, seed: world.seed });
const cases = [
  { name: "original", extra: 0, ticks: 900 },
  { name: "spread", extra: 80, ticks: 240 },
  { name: "crowded", extra: 80, ticks: 240 },
  { name: "large-spread", extra: 240, ticks: 120 },
];
const results = [];
const quantile = (a, q) => [...a].sort((a, b) => a - b)[Math.ceil(a.length * q) - 1];
for (const c of cases) {
  const a = await create(baseline),
    b = await create(candidate);
  assert.equal(a.hash(), b.hash());
  const positions = a.snapshot().agents.map((x) => x.pos);
  for (let i = 0; i < c.extra; i++) {
    const p = positions[c.name === "crowded" ? 0 : i % positions.length];
    const command = {
      cmd: "spawn",
      kind: ["villager", "fox", "bird", "bot"][i % 4],
      x: p[0] + (c.name === "crowded" ? 0 : (i % 7) - 3),
      z: p[2] + (c.name === "crowded" ? 0 : (i % 5) - 2),
    };
    assert.deepEqual(a.command(command), b.command(command));
  }
  let exactSaves = 0;
  for (let i = 0; i < c.ticks; i++) {
    if (i === 20)
      assert.deepEqual(
        a.command({ cmd: "set_weather", kind: "rain" }),
        b.command({ cmd: "set_weather", kind: "rain" }),
      );
    if (i === 40)
      assert.deepEqual(
        a.command({ cmd: "call", agent: 3, x: 10, z: 10 }),
        b.command({ cmd: "call", agent: 3, x: 10, z: 10 }),
      );
    a.tick(1);
    b.tick(1);
    assert.equal(a.hash(), b.hash(), c.name + " tick " + i);
    if (i % 30 === 0 || i === c.ticks - 1) {
      assert.deepEqual(a.save(), b.save());
      assert.deepEqual(a.snapshot(), b.snapshot());
      exactSaves++;
    }
  }
  const checkpoint = a.save();
  assert.ok(b.restore(checkpoint));
  assert.deepEqual(b.save(), checkpoint);
  assert.ok(a.restore(b.save()));
  const count = a.snapshot().agents.length;
  const times = { baseline: [], candidate: [] };
  for (let trial = 0; trial < 12; trial++) {
    for (const [name, sim] of trial % 2
      ? [
          ["candidate", b],
          ["baseline", a],
        ]
      : [
          ["baseline", a],
          ["candidate", b],
        ]) {
      assert.ok(sim.restore(checkpoint));
      const start = performance.now();
      sim.tick(30);
      times[name].push((performance.now() - start) / 30);
    }
    assert.equal(a.hash(), b.hash());
  }
  const report = {
    name: c.name,
    agents: count,
    exactTicks: c.ticks,
    exactSaveAndSnapshotChecks: exactSaves,
    finalHash: a.hash(),
    trialCount: 12,
    unit: "ms/tick",
    baselineP50: quantile(times.baseline, 0.5),
    candidateP50: quantile(times.candidate, 0.5),
    baselineP95: quantile(times.baseline, 0.95),
    candidateP95: quantile(times.candidate, 0.95),
    raw: times,
  };
  results.push(report);
  console.log(JSON.stringify(report));
}
console.log(
  JSON.stringify(
    {
      schema: "warpfield.atlas.regional-wasm/v1",
      baselineSha256: sha(baseline),
      candidateSha256: sha(candidate),
      results,
    },
    null,
    2,
  ),
);
