import assert from "node:assert/strict";
import { test } from "node:test";
import { assignGroundChecks } from "./assignment.ts";
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
test("bounded assignment matches independent exhaustive permutations on 512 cases", () => {
  const r = rng(20261202);
  let wins = 0,
    ties = 0,
    saved = 0;
  for (let k = 0; k < 512; k++) {
    const n = 1 + (k % 5),
      people = Array.from({ length: n + 2 }, (_, i) => ({
        id: i + 1,
        pos: [r() * 100, 0, r() * 100],
      }));
    const sites = Array.from({ length: n }, (_, i) => ({
      id: "s" + i,
      pos: [r() * 100, 0, r() * 100],
    }));
    const cost = (a: number, b: number) =>
      Math.round(
        Math.hypot(people[a].pos[0] - sites[b].pos[0], people[a].pos[2] - sites[b].pos[2]) * 1000,
      );
    function search(i: number, used: Set<number>): number {
      if (i === n) return 0;
      let best = Infinity;
      for (let j = 0; j < people.length; j++)
        if (!used.has(j)) {
          used.add(j);
          best = Math.min(best, cost(j, i) + search(i + 1, used));
          used.delete(j);
        }
      return best;
    }
    const plan = assignGroundChecks(people, sites),
      value = plan.reduce((s, a) => s + a.estimateMm, 0);
    assert.equal(value, search(0, new Set()));
    let greedy = 0;
    const used = new Set<number>();
    for (let i = 0; i < n; i++) {
      let best = -1;
      for (let j = 0; j < people.length; j++)
        if (!used.has(j) && (best < 0 || cost(j, i) < cost(best, i))) best = j;
      used.add(best);
      greedy += cost(best, i);
    }
    assert.ok(value <= greedy);
    wins += Number(value < greedy);
    ties += Number(value === greedy);
    saved += greedy - value;
  }
  console.log(
    "MATCHING",
    JSON.stringify({
      cases: 512,
      wins,
      ties,
      estimatedDistanceSavedMm: saved,
      qualification: "Synthetic cost-model cases, not actual path-length or travel-time gain.",
    }),
  );
});

// Independent copy of the pre-optimization recurrence, including tie order.
test("compact matching retains exact original plans at ties and full capacity", () => {
  type Person = { id: number; pos: number[] };
  type Site = { id: string; pos: number[] };
  type Assignment = ReturnType<typeof assignGroundChecks>[number];
  function reference(actors: Person[], sites: Site[]): Assignment[] {
    const n = sites.length,
      full = (1 << n) - 1;
    type State = { cost: number; choices: Assignment[] };
    let dp: Array<State | undefined> = new Array(full + 1);
    dp[0] = { cost: 0, choices: [] };
    for (const a of [...actors].sort((a, b) => a.id - b.id)) {
      const next = dp.slice();
      const costs = sites.map((s) =>
        Math.round(Math.hypot(s.pos[0] - a.pos[0], s.pos[2] - a.pos[2]) * 1000),
      );
      for (let mask = 0; mask <= full; mask++) {
        const state = dp[mask];
        if (!state) continue;
        for (let j = 0; j < n; j++) {
          if (mask & (1 << j)) continue;
          const to = mask | (1 << j),
            sum = state.cost + costs[j];
          if (!next[to] || sum < next[to]!.cost) {
            next[to] = {
              cost: sum,
              choices: [
                ...state.choices,
                { agent: a.id, poiId: sites[j].id, estimateMm: costs[j] },
              ],
            };
          }
        }
      }
      dp = next;
    }
    return dp[full]!.choices;
  }
  const r = rng(20261208);
  for (let i = 0; i < 2112; i++) {
    const n = i < 2048 ? 1 + (i % 8) : 12;
    const m = i < 2048 ? n + (i % 5) : 64;
    const range = i % 2 === 0 ? 3 : 10000;
    const pos = () => [Math.floor(r() * range), 0, Math.floor(r() * range)];
    const actors = Array.from({ length: m }, (_, j) => ({ id: m - j, pos: pos() }));
    const sites = Array.from({ length: n }, (_, j) => ({ id: `s${j}`, pos: pos() }));
    assert.deepEqual(assignGroundChecks(actors, sites), reference(actors, sites));
  }
});

test("all equal costs retain legacy actor and site priority", () => {
  const actors = Array.from({ length: 64 }, (_, i) => ({ id: 64 - i, pos: [0, 0, 0] }));
  const sites = Array.from({ length: 12 }, (_, i) => ({ id: `s${i}`, pos: [0, 0, 0] }));
  assert.deepEqual(
    assignGroundChecks(actors, sites),
    sites.map((s, i) => ({ agent: i + 1, poiId: s.id, estimateMm: 0 })),
  );
});

test("malformed identities and sparse coordinates fail before matching, then valid retry succeeds", () => {
  const valid = { id: 1, pos: [0, 0, 0] };
  const site = { id: "barn", pos: [1, 0, 0] };
  const invalid = [NaN, Infinity, -1, 0, 1.5, 1_000_001, Number.MAX_SAFE_INTEGER];
  for (const id of invalid)
    assert.throws(
      () => assignGroundChecks([valid, { id, pos: [0, 0, 0] }], [site]),
      /Invalid bounded assignment/,
    );
  for (const id of ["", " ", undefined as unknown as string])
    assert.throws(
      () => assignGroundChecks([valid], [{ ...site, id }]),
      /Invalid bounded assignment/,
    );
  const missingY = [0, 0, 0];
  delete missingY[1];
  assert.throws(
    () => assignGroundChecks([{ ...valid, pos: missingY }], [site]),
    /Invalid bounded assignment/,
  );
  assert.throws(
    () => assignGroundChecks([valid], [{ ...site, pos: missingY }]),
    /Invalid bounded assignment/,
  );
  const plan = assignGroundChecks(
    [{ id: 1_000_000, pos: [-1e6, 0, 0] }],
    [{ id: "edge", pos: [1e6, 0, 0] }],
  );
  assert.deepEqual(plan, [
    { agent: 1_000_000, poiId: "edge", estimateMm: Number(2_000_000n * 1000n) },
  ]);
});
