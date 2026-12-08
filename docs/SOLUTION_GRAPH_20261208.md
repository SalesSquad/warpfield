# Solution Graph V1 — qualification

Base: 83019a397b649c53da5fd04164a122c4d238a85e (#22). Tested formatted executable, binary and benchmark: fec0827947d840dd61ab7944a6380047c17603ec. Original prior WASM SHA256 0ddea43a0b359fb0682dc3c7d6579b18403c24ea2dfecd54afa10547c76836ae; new 02f4f0a12e0a187860d0bb78c51902a8822f2946831c576d0f50580ec8312f6e (247626 bytes).

## Method
Root-scoped trie shares each unique visit+dwell edge rather than cloning every entire route. Exact snapshot and digest, installed pack lifetime, full prefix command/geometry/trace/boundary replay, original logical budget and commit checks preserved. Internal successful plans only. Bound of 128 edges and 30000 retained command ticks, deterministic whole-graph eviction at capacity, cold retry if reuse fails. Changed flight root, install or initialization clears graph. Existing stable journal namespace retained with explicitly allowed previous WASM identities; receipt replay remains required. Session-memory only; no disk serialization or untrusted proof import.

## Measurements
Actual original and replacement WASM binaries, 80 sequential previews across 16 branches, five rounds, 12 alternating paired batches per host. Initialization and initial seed preview excluded from elapsed times. Compare every preview's tick count, start/end digest, logical work, route points and visit boundaries. 80/80 exact on each host. Logical candidate ticks 435995; old single-prefix cache avoids 312160, leaves 123835; new graph avoids 412529, leaves 23466. 81.05% fewer fresh candidate ticks relative to incumbent. 94.62% fewer relative to logical no-cache work (not a measured no-cache latency). Replay work is additional. Actual older WASM flight verified and restored with identical digest 36f3596972efa2d6.

MacBook Pro median 86.763458 -> 45.919625 ms (1.8894x). Old samples [95.349959,125.433959,90.510042,83.216208,75.056291,77.059917,83.164917,77.23075,85.038833,92.324708,88.488083,95.201666]; new [57.853917,47.957167,46.04775,53.392583,40.726083,43.687625,45.7915,41.178375,48.800792,56.365959,44.263708,44.497208].
Mac mini median 424.643792 -> 238.813916 ms (1.7781x). Old [442.12175,442.496542,421.413125,420.534375,443.456417,413.367625,427.874458,441.931917,405.395125,414.892292,432.943292,419.7995]; new [237.998041,219,238.263166,239.364667,240.537125,240.789916,241.887291,242.287834,244.602375,238.108333,237.728334,213.768291].

## Regression
Rust workspace release 63/63; npm scripts 203/203 + TS 111/111 = 314/314. Typecheck, changed-source eslint, production bundle build pass. New native tests: multiple branches and old branch revisit, exact cold plan, deterministic eviction, size caps and changed root. New actual WASM test: revisit older branch, no live root mutation, stale approval rejected, execute exact plan, root change invalidates reuse. Previous legacy journal and physical simulation regressions retained.
Log SHA256: Pro benchmark c8befc3371b8a15176d4a785ce6841d56b9f74411eae1998c896f17539b1d460; Rust 9feea921eb375e3159db333e404483757b4cd8f90173e7565fcd9e8b21067938; npm 89aac7a10112f79201785dd3c95f3045960db73703a3fc8eb3241095818208fe.

Reproduce: extract prior binary with git show 83019a397b649c53da5fd04164a122c4d238a85e:src/lib/authority/warp_core.wasm to a temporary file; run node --experimental-strip-types scripts/atlas-solution-graph-bench.mjs <prior binary>. No external paid compute, Linux/UpCloud validation, production deployment, cross-root reuse, direct SAMPO/GENOME library integration or claim of general problem-family learning. Results apply to recurrent-branch workload, not arbitrary cold requests.

## Browser acceptance
Final production bundle at fec0827947d840dd61ab7944a6380047c17603ec passed the joint Chrome E2E on reported native Apple M5 Pro Metal (ANGLE), with zero new candidate ticks on repeated preview, unchanged flight digest 36f3596972efa2d6, 207 resident flight ticks, three linked ground calls, arrival and reload verified, duplicate dispatch disabled, competing writer rejected and zero page/console errors. Existing isolated future comparison E2E also passed, with zero live commands and continued rendering. Loopback preview stopped. No GPU frame-time benchmark.

## Concurrent integration with PR #23
The independently merged resident causal-reality implementation was incorporated without conflicts at combined source c65af6074355e33b419482e53d4715fb723cd9bd. Combined npm 207/207 scripts + 112/112 TypeScript = 319/319, typecheck and production bundle build passed. Combined real browser two successive resident future comparisons passed, no live commands, unchanged flight digest, continued rendering and zero page errors. Combined npm log SHA256 a6b7cfb279503664b20697a6e227321aa3b2af83e41d53ffeed580fa38968a23, build log 197414fcacd0ad799d6ed2c2c78dc79769fa6d12d8481d5315811dfaa63db121.

Combined joint Chrome E2E also passed at c65af6074355e33b419482e53d4715fb723cd9bd: native Apple M5 Pro Metal, exact flight digest 36f3596972efa2d6, three linked ground calls, arrival and reload verified, competing writer and duplicate dispatch rejected, no page or console errors.
