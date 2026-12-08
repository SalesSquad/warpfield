# Adaptive runtime qualification — 2026-12-08

Base: `9a208b13014faec77372142377dca3e4fcd51b48`. Tested source: `f4e2660679c566aa3e77ce924d48a3308c02a5d0`. This receipt adds no executable changes.

## Accepted changes

- Sparse dispatch of the existing e1/d1 layers with original accumulation order, signed-zero replay and dense fallback; original model weights unchanged.
- Transactional multi-resident dispatch using the original pinned WASM save/restore, with hash and clock verification and fail-closed rollback failure. Exact approved flight tick budget.
- Tick-bound presentation projection and same-tick invalidation; existing scene renderer, camera, environment, authority and LOD policy remain. Unchanged projections no longer force duplicate dynamic/puppet uploads.

## Executed evidence

**Apple arm64, MacBook Pro, Node v26.13.0**, private temporary Git checkout fetched by exact commit. No existing workspace changes or deployment. Test command: `node --experimental-strip-types --test src/lib/neural/runtime.test.ts src/lib/atlas/timeline.test.ts src/lib/atlas/authority.test.ts src/lib/atlas/assignment.test.ts`.

19/19 pass on tested source, exit 0. Real pinned Rust/WASM world and flight packages. Joint expedition: three actual arrivals, flight hash 36f3596972efa2d6, resident hash da7f9ce98c177230, tick 1062. Deliberately mutate then reject the second resident command: both authorities' relevant state, resident journal and task list restored; clean retry matches control. Flight overrun rejected before mutation. Projection: 480 frames, 120 ticks, 121 snapshots including initial snapshot (instead of 481); each projected state matched an independent WASM instance; same-tick command invalidation and final hashes match. This is snapshot/upload-request reduction, **not** measured GPU frame time.

Combined exact assignment source overlay from PR #7 head `5c1caea58e93db860a6b3372900327b866f16260` in the same isolated checkout: 21/21 focused tests pass, including original assignment exhaustive and legacy tie-order tests. No branch merge or PR #7 modifications.

Full existing `npm test`: scripts 202/202 pass, TypeScript test phase 50/52 pass; two test files could not load `@tanstack/react-start` and `jose` in the dependency-free checkout. No claim of full green suite. An earlier projection test run failed because Node strip-only mode rejects constructor parameter properties; fixed before final 19/19 run.

## Actual model measurements

Benchmark script: `scripts/warpfield-adaptive-bench.mjs`, executed at `5f6fda758d06507287b1dec2e10cd909e0413aae`, same neural runtime blob as tested source. Baseline blob `e6fdee3e81e19f3cc87350ea1a0e1a9d8d265ae7`, shared checkpoint blob `adc5cea706071f2ebffe8a3820be7d2d826b0267`. Exact full-response comparison: 512 generated fixture inputs, 1,024/1,024 clearance/log results identical. Warmed, alternating order 24 paired trials, each 64 calls; below are quantiles of batch-average ms/call, not individual-request tail latency.

| Workload               | baseline p50 | candidate p50 | baseline p95 | candidate p95 |
| ---------------------- | -----------: | ------------: | -----------: | ------------: |
| Encoder incl. features |    0.0983086 |     0.0207721 |    0.1010319 |     0.0233216 |
| Clearance              |    0.3482018 |     0.2022018 |    0.4088184 |     0.3317266 |
| Log                    |    0.2791322 |     0.1037363 |    0.2937487 |     0.1140417 |

Separate V8 isolate executed exact extracted old and candidate dense function bodies after explicit TypeScript annotation stripping, on actual decoded checkpoint: 6,186 layer comparisons, 602,720 identical Float32 values (Object.is), dense and sparse input, zeros and nonfinite rejection. E1 only: 12 matched rounds of 1,024 calls, batch median 6,859 ms versus 444 ms. Isolate timing is not portable native performance evidence; prefer the Mac full model measurement above.

## Remaining

No full product dependency install, lint/format, build, browser/WebGL, GPU or iOS device qualification. Chat sandbox cannot resolve GitHub and lacks Cargo; direct UpCloud executor was not available via the current tools. Existing PR #7 remains separate. No claim of multi-million-agent simulation, new GPU/ANE backend, durable incremental checkpoint format, autonomous training or new model promotion. Preserve draft until independent integrated browser acceptance and full dependency-backed tests.
