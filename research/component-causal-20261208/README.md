# Component-Level Causal Compiler V1 — exact source-owned resident dependencies

## Source and execution

Warpfield qualified implementation 811733eb5223e632f36d5b0a6dbdf85a98e52c33, combined with already merged #24 at 3899e20e541699b61daff19607cda8b3ffde1bed. The source-owned Rust candidate is built from SalesSquad/savi@e12ff486cab0595f716d4b92d70b7959c70fb954 (original resident source). Apply source.patch from SAVI repository root; SHA256 ac930013fa63ba1aa62b12899748333b359bc20d7b690d0103f3169025e07a1f, reverse apply check passed against exact adapted source. Original resident binary SHA256 75548b81ff79fbefe17a899cb29ea0bb1e6efd6728ae45d8e3c44b4905d2e53e unchanged. Candidate src/lib/atlas/og_sim_component_candidate.wasm SHA256 b2c9430a9ce8ea9059fcc4044009a0a228bb1c2eac9614b8ccfbd3c430339653, 419826 bytes, independently pinned; original save format unchanged. Original grid and world hashes recorded in both WASM receipts. Candidate binary includes all four research modes and dense mode, default dense. No SAVI upstream merge, no change to deployed live resident authority or checkpoint namespace. Rust 1.98.1 offline locked on M5 Pro; both physical Macs on AC, Node 26.13.0 / 24.22.1. M6 fetched exact Warpfield source and candidate from GitHub independently, not an independent Rust compiler build. No new paid compute, no UpCloud/independent Linux run.

## Source-level dependency contracts

1. Weather: exact original Weather fields (float bits), global RNG, time-of-day, season, reference altitude, period and tick; reuse both output weather and updated RNG. Ecology, flock selection, pending commands and all other original global stages retain source order.
2. Birds: audited side-effect-free idle and flying non-perch subset. Exact relevant input fields and private RNG, local startled predicate, ordered flying neighbors within exact original f32 distance test, flock, grid bounds and input/output height witnesses. Only written bird fields reused; all other fields preserved. Perch selection/arrival (POIs and plants), nonfinite input or oversized neighbor set uses unchanged dense body. Broad mode uses all relevant type-matched neighbors instead of local predicate. No global mutable state is skipped. Bounded maps 32768 bird records and 8192 weather records, max 64 neighbors per record; clear on capacity, not persistent.
3. A* path: exact query floats, grid header, conservative rectangular footprint covering all actual grid reads: nearest-walkable start/goal rings, expanded cells and neighbors, line smoothing supercover, water/walk costs and all four bilinear height samples. Compare height bits, walk and water values exactly, never use a hash alone. Outside footprint edits can reuse; inside footprint edits force original A* (including failed searches). Rectangle may overapproximate actual dependencies; no claim of minimal read set. Original A* order, arithmetic and scratch expansion accounting preserved. 256 records, max 32768 cells/record, 16 MiB tracked payload. Not total memory budget; WASM memory high-water separately measured. Cell counter is conservative upper bound on checked cells (early mismatch can short circuit). No causal claim about villagers' shared state, ecology, construction or social interactions; all remain original dense logic. Manual source dependency audit, not a general static compiler or formal proof of every program.

## Qualification

Initial native test harness accidentally queued the baseline call twice, causing divergence at tick20; fixed the harness (one command per runtime), not simulator behavior. Final 19/19 Rust tests, including two source-level path invalidation tests (far vs near edits; negative path becomes reachable), three branch tests. Synthetic and actual Atlas each eight 720-tick histories, four adapted modes vs dense, 46,080 exact full save comparisons total. Actual mixed branch causal birds 24,420/36,720 reused vs broad 10,765; weather 380/5760 reused; path 134/195 reused, 707673 cell footprint check upper bound. Synthetic path 167/246 reused. Initial bird/weather-only binary and negative raw receipt retained; initial intermediate source is not separately committed. Final source patch reproduces final candidate.

Original pinned WASM vs final candidate modes dense, broad, causal, causal+path and path-only on actual Atlas. Three authored branch workloads: mixed 8x720 ticks; calls 16x480; bird fleet 8x480 with 48 additional birds. 86,400 exact tick hash comparisons and 3,040 full save comparisons per host (five adapted routes against original); two hosts total 172,800 hashes / 6,080 saves. Timing eight rotated runs per route, fresh instances, includes branch restore, command parsing, tick, terminal save, excludes compilation/factory and equality assertions. Actual source game assets; synthetic authored histories, not representative production traffic.

| workload | M5 Pro original ms | M5 Pro path-only ms | M6 original ms | M6 path-only ms |
|---|---:|---:|---:|---:|
| mixed | 60.024208 | 37.451604 | 361.251896 | 246.469167 |
| calls | 89.097063 | 45.924333 | 542.917771 | 305.966708 |
| bird fleet | 47.130542 | 47.062521 | 295.168230 | 275.303229 |

Path-only selected (1.60x/1.94x on M5, 1.47x/1.77x on M6 mixed/calls). Bird/weather caching alone is slower despite reducing fresh computations; combined caching also slower than path-only. No all-workload speedup claim. Path-only mixed/calls increases WASM high-water memory from 7.54 MB to 10.75/11.14 MB on M5; raw all-route memory and timing samples archived. Bird-heavy broad memory 47.5 MB. No GPU compute in these timings.

## Browser integration and actual product scope

Candidate is a separately pinned bundled asset lazily loaded by existing isolated forecast worker, not by normal page load. Bounded exact size and SHA verification before instantiate; only explicit mode4 allowed by vendor adapter, independent verifier and terminal reader always original resident WASM. Missing/failed HTTP transport falls back to original; corrupt bytes fail closed, not executed. Worker graph/verification session unchanged otherwise, exact parent state and output bytes verified. Candidate cannot execute live commands or import speculative state into live authority. Browser displays actual count of reused path searches. Candidate is selected for explicit forecast action when asset available; this is a deliberate engineering integration despite small end-to-end benefit, not a claim that extra download is always justified.

Actual forecast-session comparison on four roots, three targets per root, 12 requests/48 alternatives, all exact. Candidate 53 fresh and 54 reused A* searches. Eight alternating paired trials, original verifier included, session initialization separately measured, no network. M5 original 178.467479 ms vs component 172.390833 ms (~3.4% reduction); M6 original 1104.035916 vs component 1103.210251 ms (essentially flat). Initialization medians M5 9.649583 vs 10.720104 ms; M6 50.860354 vs 57.615834 ms. Extra candidate asset 419826 bytes. No material application-wide latency claim. Product test nine requests/36 alternatives, 42 reused paths, original live save/journal unchanged, corrupt candidate rejected. Full npm tests 207+113=320/320, typecheck, targeted lint and production build pass; DB migration intentionally skipped. Actual Chrome browser loopback two consecutive forecasts with candidate path label, zero path hits in those particular requests, no live commands, unchanged flight digest, frames continued, no page errors. Native Metal joint browser test actual flight digest 36f3596972efa2d6, 207 resident ticks, 3 linked ground commands, verified arrival after reload, duplicate dispatch disabled, quality switch/resize and competing writer rejected; no page/console errors. No public deployment, no device/phone or independent Linux test. Raw receipts retained.

## Reproduction

In clean SAVI checkout at source revision, from repository root:
```sh
git apply /path/to/warpfield/research/component-causal-20261208/source.patch
cd omnigenesis
WARP_ATLAS_ASSETS=/path/to/warpfield/public/living-atlas cargo +1.98.1 test --offline --locked -p og-sim -- --nocapture
CARGO_INCREMENTAL=0 CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_DEBUG=0 cargo +1.98.1 build --offline --locked --release --target wasm32-unknown-unknown -p og-sim --lib
```
From Warpfield root:
```sh
node research/component-causal-20261208/benchmark.mjs src/lib/atlas/og_sim_component_candidate.wasm /tmp/component-wasm.json
WARP_SOURCE_SHA=$(git rev-parse HEAD) node --experimental-strip-types research/component-causal-20261208/product-benchmark.mjs /tmp/component-product.json
npm test
npm run typecheck
env -u DATABASE_URL -u DIRECT_URL -u VERCEL -u VERCEL_ENV npm run build
# Start loopback preview of exact build, then
ATLAS_COMPONENT_EXPECTED=1 ATLAS_BROWSER_CHANNEL=chrome node scripts/atlas-futures-e2e.mjs http://127.0.0.1:19291/atlas
ATLAS_NATIVE_GPU=1 ATLAS_BROWSER_CHANNEL=chrome node scripts/atlas-joint-e2e.mjs http://127.0.0.1:19291/atlas
```

Open: general field-level dependency graph, side-effect-aware villager and ecology execution, direct GENOME/SAMPO/MicroFusion integration, independent Linux/UpCloud, actual production deployment. Optimize full verified preview rather than theoretical component hit count; qualify candidate asset transfer and route selection on real user workloads before broader activation.
