import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { ResidentDag } from "../src/lib/atlas/resident-dag.mjs";
import { createWasmSim } from "../vendor/omnigenesis/runtime/sim/wasm.js";
const dir = new URL("../public/living-atlas/", import.meta.url);
const read = (n) => new Uint8Array(readFileSync(new URL(n, dir)));
const worldText = new TextDecoder().decode(read("world.json")),
  world = JSON.parse(worldText);
const pin = JSON.parse(readFileSync(new URL("../src/lib/atlas/world-pin.json", import.meta.url)));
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
const t = (count) => ({ kind: "ticks", count });
const w = (weather) => ({ kind: "weather", weather });
const c = (agent, x, z) => ({ kind: "call", agent, x, z });
const rootOf = (s) => ({ bytes: s.bytes, tick: s.receipt.tick, hash: s.receipt.hash });
const factory = (n = 1024, bytes = 64 * 1024 * 1024, mode = "state") =>
  ResidentDag.create(source, n, bytes, mode);
test("causal graph joins independently reached states, retaining exact per-edge receipts", async () => {
  const graph = await factory(),
    dense = await factory(0);
  const root = graph.genesis(),
    branches = [
      [t(120), t(120)],
      [t(60), t(60), t(120)],
      [t(120), t(60), t(60)],
    ];
  const result = graph.evaluate(root, branches),
    reference = dense.evaluate(root, branches);
  assert.deepEqual(result.results, reference.results);
  assert.deepEqual(result.results[0].trace.at(-1), result.results[1].trace.at(-1));
  assert.ok(result.work.stateJoins >= 1);
  assert.ok(result.work.reusedTicks >= 120);
  const next = rootOf(result.results[0].trace[0]);
  const reroot = graph.evaluate(next, [[t(120)]]);
  assert.deepEqual(reroot.results, dense.evaluate(next, [[t(120)]]).results);
  assert.equal(reroot.work.rootReused, true);
  assert.equal(reroot.work.ticks, 0);
  assert.equal(reroot.work.reusedTicks, 120);
  const sim = await createWasmSim(
    { world, worldText, gridBytes: source.grid.slice().buffer },
    { verifiedBytes: source.wasm.slice().buffer, seed: world.seed },
  );
  sim.tick(240);
  assert.deepEqual(sim.save(), result.results[0].trace.at(-1).bytes);
});
test("same tick and different pending command cannot hit another state's edge", async () => {
  const graph = await factory(),
    dense = await factory(0),
    root = graph.genesis();
  const initial = graph.evaluate(root, [[t(120), t(120)]]);
  const queued = graph.evaluate(root, [[w("rain")]]).results[0].trace[0];
  const altered = rootOf(queued);
  assert.equal(altered.tick, root.tick);
  assert.notDeepEqual(altered.bytes, root.bytes);
  const r = graph.evaluate(altered, [[t(120), t(120)]]);
  assert.deepEqual(r.results, dense.evaluate(altered, [[t(120), t(120)]]).results);
  assert.equal(r.work.rootReused, true);
  assert.equal(r.work.ticks, 240);
  assert.notDeepEqual(r.results, initial.results);
  const old = graph.evaluate(root, [[t(120), t(120)]]);
  assert.equal(old.work.ticks, 0);
  assert.deepEqual(old.results, initial.results);
  const forged = { ...altered, hash: root.hash };
  const bad = await factory();
  assert.throws(() => bad.evaluate(forged, [[t(1)]]));
  assert.equal(bad.size.faulted, true);
});
test("unknown actor, cache limits, clear, output mutation and invalid input fail closed", async () => {
  const graph = await factory(4),
    dense = await factory(0),
    root = graph.genesis();
  const branches = [
    [t(60), c(999999, 0, 0), t(120)],
    [t(120), t(120), t(120)],
  ];
  const a = graph.evaluate(root, branches),
    b = dense.evaluate(root, branches);
  assert.deepEqual(a.results, b.results);
  assert.equal(a.results[0].completed, false);
  assert.equal(a.results[0].trace.length, 2);
  assert.ok(graph.size.nodes <= 4);
  assert.ok(graph.size.bytes <= 64 * 1024 * 1024);
  a.results[1].trace[0].bytes[0] ^= 255;
  assert.deepEqual(graph.evaluate(root, branches).results, b.results);
  const before = graph.size;
  assert.throws(() => graph.evaluate(root, [[t(121)]]));
  assert.deepEqual(graph.size, before);
  graph.clear();
  assert.equal(graph.size.nodes, 0);
  assert.equal(graph.size.bytes, 0);
  assert.deepEqual(graph.evaluate(root, branches).results, b.results);
});

test("independent exact-edge verifier caches only source-confirmed transitions and rejects forged receipts", async () => {
  const graph = await factory(),
    root = graph.genesis(),
    verifier = await ResidentDag.createVerifier(source);
  const branches = [
    [t(120), t(120)],
    [t(60), t(60), t(120)],
    [t(120), c(999999, 0, 0), t(120)],
  ];
  const result = graph.evaluate(root, branches).results;
  const first = verifier.verify(root, branches, result);
  assert.equal(first.checked, 7);
  assert.equal(first.reusedTicks, 240);
  const again = verifier.verify(root, branches, result);
  assert.equal(again.freshTicks, 0);
  assert.equal(again.checked, 7);
  const next = rootOf(result[0].trace[0]),
    tail = graph.evaluate(next, [[t(120)]]).results;
  assert.equal(verifier.verify(next, [[t(120)]], tail).freshTicks, 0);
  const forged = structuredClone(result);
  forged[0].trace[1].bytes[1] ^= 1;
  assert.throws(() => verifier.verify(root, branches, forged), /replay mismatch/);
  assert.equal(verifier.size.faulted, true);
  assert.throws(() => verifier.verify(root, branches, result), /faulted/);
  const cases = [
    (x) => {
      x[0].trace[0].receipt.hash = "0000000000000000";
    },
    (x) => {
      x[0].trace.pop();
    },
    (x) => {
      x[2].completed = true;
    },
    (x) => {
      x[0].trace[0].receipt.code = 1;
    },
    (x) => {
      x.pop();
    },
  ];
  for (const mutate of cases) {
    const v = await ResidentDag.createVerifier(source);
    const copy = structuredClone(result);
    mutate(copy);
    assert.throws(() => v.verify(root, branches, copy));
    assert.equal(v.size.faulted, true);
  }
  const bounded = await ResidentDag.createVerifier(source, 1);
  bounded.verify(root, branches, result);
  assert.ok(bounded.size.records <= 1);
  assert.ok(bounded.verify(root, branches, result).freshTicks > 0);
});
