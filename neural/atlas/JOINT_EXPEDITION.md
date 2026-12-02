# Joint Living Atlas expedition — deterministic cooperation

Base: SalesSquad/warpfield@1529eb8a1bfc1ef324ba901951f197eafb1c8872.
Uses the actual previously qualified 38-POI SAVI geometry, existing V7 Flight
authority and original source-pinned og-sim WASM. No replacement world,
physics, residents or cloud model. The same browser assets and authority
binaries are unchanged.

## Executable behavior

- Existing expedition approval now creates a paired resident start boundary.
  Exactly one resident tick per two **accepted** flight ticks, with a carried
  odd-tick remainder, at either playback rate or render batch size. Idle
  time is explicit resident tick count. Flight and residents remain distinct
  deterministic authorities, not a continuous joint collision solver.
- Existing local flight history is extended with the bounded resident replay
  timeline, rather than a new server ledger. Call commands record exact
  before/after hashes. Flight terminal boundaries bind flight digest and
  resident hash. Reload replays the original resident simulation from
  genesis, verifies all commands and flight boundaries, and reconstructs
  ground-task outcomes. Local records are not account-authenticated.
  Older flight-only histories retain their flights; the resident timeline
  starts fresh with an explicit base-flight count (no historic resident
  state invented). Checkpoint after terminal/dispatch, periodically while
  idle, and on pagehide, including accepted interrupted-flight prefix.
- User-visible Resume unfinished stops uses only the completed prefix from
  the last accepted interrupted flight receipt. It prepares a new itinerary
  for review; does not repeat completed stops or automatically launch.
- Dispatch surveyed-site checks matches distinct available villagers to
  actual completed aerial stops. Exact subset-DP minimum sum of rounded
  horizontal distance, one actor per site. This is a geometric cost model,
  not a guarantee of path length or time. The original og-sim performs
  all movement. Each accepted call links to the actual air mission/digest.
  Arrival requires the source's arrived/call log event at or after issue
  and observed planar distance <=0.75 m. Off-target and timeout are not
  successful arrival. Duplicate dispatch for the same completed site and
  survey is rejected. Failed calls are retained; an unverified timeout is
  not a cancellation command to the original sim.
- Bounded local research session: at most 36,000 resident ticks, 256 timeline
  events, 12 concurrent assignments, 2,400-tick per-call deadline. At capacity
  export/reset; no unattended permanent service or unlimited history.

## Actual qualification

See evidence/joint-headless.json. On MacBook Pro, original WASM:
415 air ticks and 207 resident ticks, independent runs with batch 7/120
identical. Interrupted at 180 flight ticks, resume only unfinished stops,
independent replay exact. Aino from home to market-2 actually moved >4 m
and arrived at observed tick 93. Three-stop ground survey dispatched three
distinct villagers; all three arrived (observed ticks 313, 954, 568, dispatch
at 222). Final flight 36f3596972efa2d6 and resident da7f9ce98c177230
at tick 1062 independently replayed. Altered joint or survey hash rejected.
512 independent exhaustive assignment controls: 182 lower estimated cost
than greedy, 330 ties. No actual travel-time superiority assertion.
197 script + 92 TypeScript tests, lint (0 errors, 5 inherited warnings),
typecheck and production build passed. Existing database migration skipped
with DATABASE_URL unset.

## Remaining limits

No new continuous collision qualification, newer OMNIGENESIS floating
islands/observatory merge, V2 changing-world planner transfer, external
Chibi agent authentication/connection, multiplayer, physical GPU/iOS
qualification or production deployment. The ground workers are original
SAVI villagers, not Chibi agents. See browser receipt if present.
