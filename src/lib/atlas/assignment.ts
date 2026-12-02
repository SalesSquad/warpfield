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
    full = (1 << n) - 1;
  type State = { cost: number; choices: Assignment[] };
  let dp: Array<State | undefined> = new Array(full + 1);
  dp[0] = { cost: 0, choices: [] };
  for (const a of people) {
    const next = dp.slice();
    const cost = sites.map((s) =>
      Math.round(Math.hypot(s.pos[0] - a.pos[0], s.pos[2] - a.pos[2]) * 1000),
    );
    for (let mask = 0; mask <= full; mask++) {
      const state = dp[mask];
      if (!state) continue;
      for (let j = 0; j < n; j++)
        if (!(mask & (1 << j))) {
          const to = mask | (1 << j),
            sum = state.cost + cost[j];
          if (!next[to] || sum < next[to]!.cost)
            next[to] = {
              cost: sum,
              choices: [...state.choices, { agent: a.id, poiId: sites[j].id, estimateMm: cost[j] }],
            };
        }
    }
    dp = next;
  }
  const answer = dp[full];
  if (!answer) throw Error("No complete assignment");
  return answer.choices;
}
