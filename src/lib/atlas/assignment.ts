/** Exact bounded min-cost matching, no geometric path or arrival guarantee.
 * Cost is rounded horizontal distance in millimetres. Original og-sim remains
 * responsible for pathfinding and actual movement.
 */
export type Assignment = { agent: number; poiId: string; estimateMm: number };
type Site = { id: string; pos: readonly number[] };
type Person = { id: number; pos: readonly number[] };
export function assignGroundChecks(actors: Person[], sites: Site[]): Assignment[] {
  if (
    !sites.length ||
    sites.length > 12 ||
    actors.length < sites.length ||
    actors.length > 64 ||
    new Set(sites.map((s) => s.id)).size !== sites.length ||
    new Set(actors.map((a) => a.id)).size !== actors.length ||
    [...actors, ...sites].some(
      (a) => a.pos.length !== 3 || !a.pos.every((v) => Number.isFinite(v) && Math.abs(v) <= 1e6),
    )
  )
    throw Error("Invalid bounded assignment");
  const people = [...actors].sort((a, b) => a.id - b.id);
  const n = sites.length,
    full = (1 << n) - 1,
    width = full + 1;
  // Keep the original iteration order and strict improvement rule: equal-cost
  // candidates retain the previously selected plan, including skipped actors.
  let dp = new Float64Array(width).fill(Infinity);
  let next = new Float64Array(width);
  const choices = new Uint8Array(people.length * width);
  const costs = people.map((a) =>
    sites.map((s) => Math.round(Math.hypot(s.pos[0] - a.pos[0], s.pos[2] - a.pos[2]) * 1000)),
  );
  dp[0] = 0;
  for (let i = 0; i < people.length; i++) {
    next.set(dp);
    const cost = costs[i],
      row = i * width;
    for (let mask = 0; mask <= full; mask++) {
      const state = dp[mask];
      if (state === Infinity) continue;
      // Visit unset bits in ascending site order, as in the original loop.
      let available = full ^ mask;
      while (available) {
        const bit = available & -available;
        const j = 31 - Math.clz32(bit);
        const to = mask | bit,
          sum = state + cost[j];
        if (sum < next[to]) {
          next[to] = sum;
          choices[row + to] = j + 1;
        }
        available ^= bit;
      }
    }
    const previous = dp;
    dp = next;
    next = previous;
  }
  if (!Number.isFinite(dp[full])) throw Error("No complete assignment");
  const answer: Assignment[] = [];
  let mask = full;
  for (let i = people.length - 1; i >= 0 && mask; i--) {
    const j = choices[i * width + mask] - 1;
    if (j < 0) continue;
    answer.push({ agent: people[i].id, poiId: sites[j].id, estimateMm: costs[i][j] });
    mask ^= 1 << j;
  }
  if (mask) throw Error("Incomplete assignment reconstruction");
  return answer.reverse();
}
