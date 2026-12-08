# Unified compiler — SAMPO and parametric manifold qualification (2026-12-09)

Base main 27afbfdb2328c25aadcb2235bba3e3e9e73a45a6. Exact combined tested source c2c5419cd9e463da6469f99161a207a1d0090883 merges original PR #28 head d427437d47cffc31a55ee35173c23ede67025181 and separately qualified SAMPO source 0734170e01c9dcdbbf052b5a4c9c6f14294dcc80. Conflicts in generated WASM and pin resolved by rebuilding combined Rust source. New WASM SHA256 abce931e9e0f7164470480c95d2ca5d439595b1c08ed98ccb1efc62e2dd4014c. Historical receipts accepted only through exact replay; explicit compatibility list retains the prior main and qualified #28 identity.

## Actual upstream linkage

SAMPO repository SalesSquad/sampo revision 1310092ced2ca17ec845d2da5885ff46aefa9f9b, crate crates/sampo-math. All four files copied byte-identically, Git blobs independently checked:
- Cargo.toml d64da2f930f642e68c76e44b3bc8068c7d2d722b
- src/lib.rs ddf0ada5f14f5ff6e079c7a575410e38c95391e1
- src/integer.rs f0b5c87cdf7d79f1894d9086c133c4e9b302adcd
- src/distance.rs 8f034b9203b8616e8de2e084d2c28a25972fa171

The crate is a direct local Cargo dependency of warp-wasm. The production Atlas arrival and cached-prefix acceptance predicates use checked exact integer dot products after per-axis necessary rejection. No approximations, no floating point. Existing authoritative replay remains. One million deterministic comparisons against independent saturating u128 reference, 391089 accepted, all exact, including extreme i64 values and radius boundaries. This is a threshold predicate, not a general SAMPO theorem prover. Workspace minimum Rust raised to 1.99.1 to satisfy upstream crate; tested 1.100.1.

## Measured combined evidence

Actual prior WASM c6fa4c9a06ebba2b47eb40a7eacc5d86668bb1d4ce8130fd60c183349177cf58 vs combined on MacBook Pro, 12 alternating matched batches each:
- Dwell family: 80/80 exact previews; logical candidate ticks 416240, incumbent fresh 314738, new fresh 0 after seed warmup. Median 183.4834375 -> 48.1338755 ms (3.81x). Replay work and initial warmup are not zero; warmup is excluded from timed batches.
- Unchanged dwell recurrent/time-equivalent branches: 80/80 exact previews, candidate-work reuse unchanged 412529/435995. Median 40.9037705 -> 41.623333 ms (~1.76% slower in this run). Separately linked SAMPO without #28 gave 40.140958 -> 40.0563125 ms (effectively flat). No generic acceleration claim; report the tradeoff.
- Prior actual flight replay exact 36f3596972efa2d6.
- Original #28 binary independently rechecked on Mac mini: 80/80 same dwell-family parity, old fresh 314738/new 0, 65/65 Rust tests; median 2048.48 -> 466.41 ms in variable shared-host conditions. Not a combined binary benchmark. Existing #28 Linux receipt retained; combined Linux not run.

Combined Rust workspace release tests with predictive-research: 75/75 (includes SAMPO library and million-case predicate test). npm 207/207 scripts + 118/118 TS = 325/325. Typecheck, changed-source lint, offline WASM build and production bundle build pass. Actual Chrome native Apple M5 Pro Metal: durable hint requalification on reload, 60 dwell ticks -> exact 472-tick preview, zero additional candidate steps, unchanged root, no transferred approval/live receipts, zero page/console errors. Joint flight/ground/reload acceptance: exact digest 36f3596972efa2d6, 207 resident ticks, three linked calls, competing writer and duplicate dispatch rejected, no errors. Local preview stopped.

Logs SHA256: combined Rust 6be3a1d6c98d6feb9255aac6ab5a376cd0b7f60954812a8c3388346f51cc38d7; npm 373919d7aa73175e63d651bfc24cdd61119215c205317601a1b13f761b8ccacb; dwell benchmark b9e5770469d261b19040b17d83961e17ac592e52b6439a9639be557d717894dc; dwell browser b3c34b5005f631a32ae92199be4e66dc869de683d654b8fc68a140d3249ba187; joint fb0da4d2093f1dd108b55d93060c8fb5363da91194e8d2f9ed3b79dc73307dae.

## Boundaries

Durable plans remain untrusted request hints, at most four recompiled at startup; no persisted compiled proof import, no cold-start speedup claim. Parametric equivalence is limited to stationary dwell edits and same physical pose/time shift in the installed static geometry. GENOME V7 is still an open Conductor PR #493 (f511f918999e18aca73d130875725fdc1d1dd719), its ordered-column kernel is tied to SAVI model dimensions and reference precision. MicroFusion V7 open SAVI PR #83 (c55fa6cba83f35ddcc3d398d16c505c33fb779ba) exposes native device-resident character sample/render views, not a browser flight authority backend. Neither is linked; no claim of upstream promotion, cross-session proofs, general physical equivalence or production deployment. Sandbox lacked Cargo and GitHub DNS, no verified UpCloud execution route; tests in isolated Mac checkouts. No new paid workers allocated.
