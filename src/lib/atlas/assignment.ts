/** Exact bounded min-cost matching, no geometric path or arrival guarantee.
 * Cost is rounded horizontal distance in millimetres. Original og-sim remains
 * responsible for pathfinding and actual movement.
 */
export type Assignment = { agent: number; poiId: string; estimateMm: number };
type Site = { id: string; pos: readonly number[] };
type Person = { id: number; pos: readonly number[] };
// Keep identity preflight consistent with ResidentTimeline.call. A malformed
// later resident must not allow an earlier matching call to take effect.
const validPosition = (pos: unknown): pos is readonly number[] =>
  Array.isArray(pos) &&
  pos.length === 3 &&
  [0, 1, 2].every(
    (i) => typeof pos[i] === "number" && Number.isFinite(pos[i]) && Math.abs(pos[i]) <= 1e6,
  );
export function assignGroundChecks(actors: Person[], sites: Site[]): Assignment[] {
  if (
    !Array.isArray(actors) ||
    !Array.isArray(sites) ||
    !sites.length ||
    sites.length > 12 ||
    actors.length < sites.length ||
    actors.length > 64 ||
    [...actors].some(
      (a) =>
        !a || !Number.isSafeInteger(a.id) || a.id < 1 || a.id > 1_000_000 || !validPosition(a.pos),
    ) ||
    [...sites].some(
      (s) => !s || typeof s.id !== "string" || !s.id.trim() || !validPosition(s.pos),
    ) ||
    new Set(sites.map((s) => s.id)).size !== sites.length ||
    new Set(actors.map((a) => a.id)).size !== actors.length
  )
    throw Error("Invalid bounded assignment");
  const people = [...actors].sort((a, b) => a.id - b.id);
  const costs = sites.map((s) =>
    people.map((a) => Math.round(Math.hypot(s.pos[0] - a.pos[0], s.pos[2] - a.pos[2]) * 1000)),
  );
  const n = sites.length,
    m = people.length;
  const fast = hungarian(costs, 0, Infinity);
  // The integer dual certificate identifies whether another optimum exists.
  // Every optimal alternative uses only tight edges and covers negative-dual
  // columns. An alternating cycle, or a path from a zero-dual column to an
  // unmatched column, is exactly the ambiguity condition.
  const edges = Array.from({ length: n }, () => [] as number[]);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < m; j++) {
      if (j === fast.columns[i] || costs[i][j] !== fast.u[i + 1] + fast.v[j + 1]) continue;
      edges[i].push(fast.p[j + 1] - 1);
    }
  }
  const color = new Uint8Array(n),
    free = new Uint8Array(n);
  let ambiguous = false;
  function visit(i: number) {
    if (color[i] === 1) {
      ambiguous = true;
      return;
    }
    if (color[i] === 2) return;
    color[i] = 1;
    for (const j of edges[i]) {
      if (j < 0) free[i] = 1;
      else {
        visit(j);
        free[i] |= free[j];
      }
    }
    color[i] = 2;
  }
  for (let i = 0; i < n; i++) visit(i);
  for (let i = 0; i < n; i++) {
    if (free[i] && fast.v[fast.columns[i] + 1] === 0) ambiguous = true;
  }
  let columns = fast.columns;
  if (ambiguous) {
    // Legacy DP ties prefer skipping the latest actor, then the highest site
    // index, then the same rule recursively. Encode that exact lexicographic
    // order as base-(n+1) digits; the primary integer cost always dominates.
    const weights = [1n],
      base = BigInt(n + 1);
    for (let j = 1; j <= m; j++) weights.push(weights[j - 1] * base);
    const scale = weights[m];
    const exact = costs.map((row, i) =>
      row.map((cost, j) => BigInt(cost) * scale + BigInt(n - i) * weights[j]),
    );
    columns = hungarian(exact, 0n, null).columns;
  }
  return columns
    .map((j, i) => ({ agent: people[j].id, poiId: sites[i].id, estimateMm: costs[i][j] }))
    .sort((a, b) => a.agent - b.agent);
}

/** Rectangular shortest augmenting-path assignment. All operations are exact
 * integers (bounded Number fast path or BigInt lexicographic fallback). */
function hungarian<T extends number | bigint>(cost: T[][], zero: T, infinity: T | null) {
  const n = cost.length,
    m = cost[0].length;
  const u = Array<T>(n + 1).fill(zero),
    v = Array<T>(m + 1).fill(zero);
  const p = new Int32Array(m + 1),
    way = new Int32Array(m + 1);
  // Generic arithmetic stays in one numeric domain per invocation.
  const add = (a: T, b: T): T =>
    (typeof a === "bigint" ? a + (b as bigint) : (a as number) + (b as number)) as T;
  const sub = (a: T, b: T): T =>
    (typeof a === "bigint" ? a - (b as bigint) : (a as number) - (b as number)) as T;
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = Array<T | null>(m + 1).fill(infinity),
      used = new Uint8Array(m + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta: T | null = infinity,
        j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = sub(sub(cost[i0 - 1][j - 1], u[i0]), v[j]);
        const prev = minv[j];
        if (prev === null || cur < prev) {
          minv[j] = cur;
          way[j] = j0;
        }
        const best = minv[j]!;
        if (delta === null || best < delta) {
          delta = best;
          j1 = j;
        }
      }
      if (delta === null || j1 === 0) throw Error("No complete assignment");
      for (let j = 0; j <= m; j++) {
        if (used[j]) {
          u[p[j]] = add(u[p[j]], delta);
          v[j] = sub(v[j], delta);
        } else if (minv[j] !== null) minv[j] = sub(minv[j]!, delta);
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0 !== 0);
  }
  const columns = Array<number>(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j]) columns[p[j] - 1] = j - 1;
  if (columns.some((j) => j < 0)) throw Error("Incomplete assignment reconstruction");
  return { columns, u, v, p };
}
