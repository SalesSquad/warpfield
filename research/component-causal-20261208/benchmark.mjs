import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
const root = new URL("../../public/living-atlas/", import.meta.url);
const read = (n) => new Uint8Array(readFileSync(new URL(n, root)));
const sha = (x) => createHash("sha256").update(x).digest("hex");
const grid = read("grid.bin"),
  world = read("world.json"),
  original = read("og_sim.wasm");
const candidate = new Uint8Array(readFileSync(process.argv[2]));
assert.equal(sha(original), "75548b81ff79fbefe17a899cb29ea0bb1e6efd6728ae45d8e3c44b4905d2e53e");
assert.equal(sha(grid), "48d02adfcf364dbf6fb8d1f3cded4370c8b01b01c3752d1871c38e9bb1eec6c8");
assert.equal(sha(world), "78208d4754582ba4b70ca55a1a81b96757dd9cb65f573033e740eec84ee10e50");
const origMod = await WebAssembly.compile(original),
  candidateMod = await WebAssembly.compile(candidate);
const enc = new TextEncoder(),
  dec = new TextDecoder();
function create(mod, mode = 0) {
  const x = new WebAssembly.Instance(mod, {}).exports;
  const put = (b) => {
    const p = x.og_alloc(b.length);
    new Uint8Array(x.memory.buffer).set(b, p);
    return p;
  };
  const call = (b, f) => {
    const p = put(b);
    try {
      return f(p, b.length);
    } finally {
      x.og_free(p, b.length);
    }
  };
  const take = (p) => {
    const b = BigInt.asUintN(64, p),
      start = Number(b >> 32n),
      len = Number(b & 0xffffffffn);
    return new Uint8Array(x.memory.buffer).slice(start, start + len);
  };
  const gp = put(grid),
    wp = put(world);
  assert.equal(x.og_create(gp, grid.length, wp, world.length, 20261201n), 0);
  x.og_free(gp, grid.length);
  x.og_free(wp, world.length);
  if (x.og_component_mode) assert.equal(x.og_component_mode(mode), 0);
  return {
    tick: (n) => x.og_tick(n),
    command: (c) => call(enc.encode(JSON.stringify(c)), x.og_command),
    save: () => take(x.og_save()),
    restore: (b) => assert.equal(call(b, x.og_restore), 0),
    hash: () => BigInt.asUintN(64, x.og_hash()).toString(16),
    snapshot: () => JSON.parse(dec.decode(take(x.og_snapshot()))),
    stats: () =>
      Object.fromEntries(
        [
          "weatherFresh",
          "weatherReused",
          "birdFresh",
          "birdReused",
          "birdFallback",
          "otherFresh",
          "evictions",
          "pathFresh",
          "pathReused",
          "pathCellsCheckedUpperBound",
          "pathInvalidated",
          "pathEvictions",
        ].map((k, i) => [k, Number(x.og_component_stat?.(i) ?? 0n)]),
      ),
    memory: () => x.memory.buffer.byteLength,
  };
}
const routes = [
  ["original", origMod, 0],
  ["dense", candidateMod, 0],
  ["broad", candidateMod, 1],
  ["causal", candidateMod, 2],
  ["causalPath", candidateMod, 3],
  ["pathOnly", candidateMod, 4],
];
const branch = (i, t, kind) => {
  if (t === 20) return { cmd: "call", agent: 3, x: i * 3 - 9, z: 10 };
  if (kind === "mixed") {
    if (t === 40 && i % 3 === 0) return { cmd: "set_weather", kind: "rain" };
    if (t === 90 && i % 2 === 0) return { cmd: "plant", kind: "pine", x: -8, z: 20 };
    if (t === 180 && i % 2 === 1) return { cmd: "spawn", kind: "bird", x: -10, z: 20 };
    if (t === 260) return { cmd: "build", kind: "bridge", x: 20, z: 0 };
    if (t === 450 && i % 2 === 0) return { cmd: "set_time", tod: 0.8 };
    if (t === 600) return { cmd: "set_weather", kind: "auto" };
  }
  return null;
};
const scenarios = [
  { name: "mixed", branches: 8, ticks: 720, extra: 0 },
  { name: "calls", branches: 16, ticks: 480, extra: 0 },
  { name: "bird-fleet", branches: 8, ticks: 480, extra: 48 },
];
const results = [];
for (const s of scenarios) {
  const sim = routes.map(([name, mod, mode]) => ({ name, engine: create(mod, mode) }));
  for (let i = 0; i < s.extra; i++)
    for (const { engine } of sim)
      assert.equal(
        engine.command({
          cmd: "spawn",
          kind: "bird",
          x: (i % 8) * 5 - 20,
          z: Math.floor(i / 8) * 5 - 15,
        }),
        0,
      );
  if (s.extra) for (const { engine } of sim) engine.tick(1);
  const genesis = sim[0].engine.save();
  for (const { engine } of sim) assert.deepEqual(engine.save(), genesis);
  let exactSaves = 0,
    exactBytes = 0,
    exactHashes = 0;
  const end = [];
  for (let i = 0; i < s.branches; i++) {
    for (const { engine } of sim) engine.restore(genesis);
    for (let t = 0; t < s.ticks; t++) {
      const cmd = branch(i, t, s.name);
      if (cmd) for (const { engine } of sim) assert.equal(engine.command(cmd), 0);
      for (const { engine } of sim) engine.tick(1);
      const hash = sim[0].engine.hash();
      for (const { name, engine } of sim.slice(1)) {
        assert.equal(engine.hash(), hash, name + " " + s.name + " branch " + i + " tick " + t);
        exactHashes++;
      }
      if (t % 30 === 0 || t === s.ticks - 1) {
        const save = sim[0].engine.save();
        for (const { engine } of sim.slice(1)) {
          assert.deepEqual(engine.save(), save);
          exactSaves++;
          exactBytes += save.length;
        }
      }
    }
    end.push(sim[0].engine.save());
  }
  const work = Object.fromEntries(sim.map(({ name, engine }) => [name, engine.stats()]));
  // Eight paired/rotated fresh instances; includes restore, commands, tick and
  // endpoint save, excludes factory/compilation and equality assertions.
  const timing = Object.fromEntries(routes.map(([n]) => [n, []]));
  const memory = Object.fromEntries(routes.map(([n]) => [n, []]));
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < routes.length; j++) {
      const [name, mod, mode] = routes[(i + j) % routes.length],
        engine = create(mod, mode);
      const finals = [];
      const start = performance.now();
      for (let b = 0; b < s.branches; b++) {
        engine.restore(genesis);
        let at = 0;
        for (let t = 0; t < s.ticks; t++) {
          const cmd = branch(b, t, s.name);
          if (!cmd) continue;
          engine.tick(t - at);
          at = t;
          assert.equal(engine.command(cmd), 0);
        }
        engine.tick(s.ticks - at);
        finals.push(engine.save());
      }
      timing[name].push(performance.now() - start);
      memory[name].push(engine.memory());
      for (let b = 0; b < end.length; b++)
        assert.deepEqual(finals[b], end[b], name + " timed branch " + b);
    }
  }
  const med = (x) => {
    const a = [...x].sort((a, b) => a - b);
    return (a[3] + a[4]) / 2;
  };
  const rec = {
    ...s,
    exactHashes,
    exactSaves,
    exactBytes,
    work,
    timing,
    medianMs: Object.fromEntries(Object.entries(timing).map(([k, v]) => [k, med(v)])),
    peakWasmMemoryBytes: Object.fromEntries(
      Object.entries(memory).map(([k, v]) => [k, Math.max(...v)]),
    ),
  };
  results.push(rec);
  console.log(
    JSON.stringify({
      name: s.name,
      exactHashes,
      exactSaves,
      work,
      medianMs: rec.medianMs,
      peakWasmMemoryBytes: rec.peakWasmMemoryBytes,
    }),
  );
}
writeFileSync(
  process.argv[3],
  JSON.stringify(
    {
      schema: "warpfield.component-causal-wasm/v1",
      baselineSha256: sha(original),
      candidateSha256: sha(candidate),
      gridSha256: sha(grid),
      worldSha256: sha(world),
      results,
      scope:
        "Original pinned actual Atlas WASM vs candidate dense, broad dependency, local causal, combined path and path-only modes. Synthetic branch commands; full hash every tick and exact full save at cadence and endpoints. Timing includes branch restores, command parsing, tick and save; excludes factory/compilation.",
    },
    null,
    2,
  ) + "\n",
);
