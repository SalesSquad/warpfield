// Run from the repository root with Node 26 and the pinned base commit available.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { stripTypeScriptTypes } from "node:module";
import { performance } from "node:perf_hooks";
import * as candidate from "../src/lib/neural/runtime.ts";

const base = "9a208b13014faec77372142377dca3e4fcd51b48";
const runtimePath = "src/lib/neural/runtime.ts";
const weightPath = "src/lib/neural/weights.ts";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const baseBlob = git("rev-parse", base + ":" + runtimePath);
assert.equal(baseBlob, "e6fdee3e81e19f3cc87350ea1a0e1a9d8d265ae7");
assert.equal(git("rev-parse", "HEAD:" + weightPath), "adc5cea706071f2ebffe8a3820be7d2d826b0267");
assert.equal(git("rev-parse", base + ":" + weightPath), git("rev-parse", "HEAD:" + weightPath));
assert.equal(git("hash-object", runtimePath), git("rev-parse", "HEAD:" + runtimePath));
assert.equal(git("hash-object", weightPath), git("rev-parse", "HEAD:" + weightPath));
const weightUrl = new URL("../src/lib/neural/weights.ts", import.meta.url).href;
const original = stripTypeScriptTypes(git("show", base + ":" + runtimePath)).replace(
  '"./weights.ts"',
  JSON.stringify(weightUrl),
);
const baseline = await import(
  "data:text/javascript;base64," + Buffer.from(original).toString("base64")
);
const phrases = [
  "take me left and up through icy blue",
  "oikealle, nouse, violetti",
  "straight and level, golden light",
  "somewhere quiet and cold",
  "veer right and drop altitude",
  "vie minut vasemmalle päin",
  "not left",
  "",
  "🪐 tähtisumu",
  "go left or right",
  "please do not turn right",
];
const inputs = Array.from({ length: 512 }, (_, i) => ({
  wish: phrases[i % phrases.length],
  heading: i * 0.027,
  warp: (i % 81) / 10,
  places: Array.from({ length: i % 25 }, (_, j) => ({
    sector: "Recorded-" + j,
    mood: ["ice", "amber", "violet"][(i + j) % 3],
  })),
}));
let compared = 0;
for (const x of inputs) {
  assert.deepEqual(
    candidate.neuralClearance(x.wish, x.heading, x.warp),
    baseline.neuralClearance(x.wish, x.heading, x.warp),
  );
  assert.deepEqual(candidate.neuralLog(x.places), baseline.neuralLog(x.places));
  compared += 2;
}
const sample = inputs.slice(0, 64);
const workloads = {
  encoder: (m, x) => m.encode(m.navFeatures(x.wish, x.heading, x.warp)),
  clearance: (m, x) => m.neuralClearance(x.wish, x.heading, x.warp),
  log: (m, x) => m.neuralLog(x.places),
};
const quantile = (a, q) => [...a].sort((x, y) => x - y)[Math.ceil(a.length * q) - 1];
for (const [name, run] of Object.entries(workloads)) {
  const values = { baseline: [], candidate: [] };
  for (let i = 0; i < 4; i++)
    for (const m of [baseline, candidate]) for (const x of sample) run(m, x);
  for (let i = 0; i < 24; i++) {
    for (const key of i % 2 ? ["candidate", "baseline"] : ["baseline", "candidate"]) {
      const m = key === "baseline" ? baseline : candidate;
      const start = performance.now();
      for (const x of sample) run(m, x);
      values[key].push((performance.now() - start) / sample.length);
    }
  }
  console.log(
    JSON.stringify({
      workload: name,
      unit: "ms/call (batch average)",
      trials: 24,
      callsPerTrial: sample.length,
      baselineP50: quantile(values.baseline, 0.5),
      candidateP50: quantile(values.candidate, 0.5),
      baselineP95: quantile(values.baseline, 0.95),
      candidateP95: quantile(values.candidate, 0.95),
      raw: values,
    }),
  );
}
console.log(
  JSON.stringify({
    comparisons: compared,
    source: git("rev-parse", "HEAD"),
    baseline: base,
    node: process.version,
    arch: process.arch,
    platform: process.platform,
  }),
);
