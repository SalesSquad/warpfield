# Regional resident WASM — qualified research candidate

The existing resident pin remains authoritative. This directory contains a candidate, not an activated production backend. The first sorted-axis implementation is rejected; the second uses conservative axis bucket bitsets, exact source-order iteration, and dense fallback for small, invalid, or crowded populations. It does not approximate distances or skip simulation ticks.

Source: SalesSquad/savi commit e12ff486cab0595f716d4b92d70b7959c70fb954. Candidate sim.rs Git blob 93215b015397121579a3942c2d2b5572dd9d9478. Apply `savi-region-bitset.patch` with `git apply --unidiff-zero` from the exact SAVI repository root. Build from `omnigenesis` using `CARGO_INCREMENTAL=0 CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_DEBUG=0 cargo +1.98.1 build --offline --locked --release --target wasm32-unknown-unknown -p og-sim --lib`. Candidate binary SHA-256: 4adb396b0d96c1a58b07fd5f066e80f71ef675bb3ae575e1dc7139440e8a2f90 (394102 bytes).

From Warpfield root run `node scripts/atlas-regional-wasm.mjs research/adaptive-runtime-region-20261208/og_sim_region_candidate.wasm`. The oracle is the existing pinned original resident binary, actual Atlas world and grid, and real resident commands. Both implementations have 1500 tick hashes identical, 54 direct save/snapshot comparisons, cross-restore checks, and 48 paired endpoint comparisons. Native SAVI tests: 16 passed, including 4000 neighborhood queries and 720 ticks across forced dense versus indexed simulations. Measurements use 12 alternating paired trials with 30 ticks each, on Apple M5 Pro, not GPU or Linux qualification.

| Population / workload | Original p50 ms/tick | Candidate p50 | Decision |
|---|---:|---:|---|
| 18 original | 0.002861 | 0.003019 | retain original |
| 98 spread | 0.025143 | 0.023629 | research gain |
| 98 crowded | 0.025453 | 0.025489 | essentially flat |
| 258 spread | 0.118147 | 0.091800 | research gain |

Raw timings and rejected sorted-axis evidence are in the JSON files. No claim of universal speedup, production activation, or native GPU integration. The current product world has 18 residents; changing its pinned WASM would risk existing journal identity and offers no measured benefit. Before activating in a large-population product, qualify source-owned deployment, versioned journal migration, real browser performance and rollback, including adverse and dense populations. Existing runtime, weights, and resident pin are unchanged.
