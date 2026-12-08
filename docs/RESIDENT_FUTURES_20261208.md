# Resident futures — product integration qualification, 2026-12-08

Base: 7564e04107a5cf850447c06b644eefa6a274de64 (Predictive Reality Engine V1, PR #19).
Exact tested source: def44f71ee1046c88b9dc4630e1b96dc95b50143.
Existing source: resident DAG moved from research to a single browser-portable module, with the old research path re-exporting it. Original pinned resident WASM and actual Atlas source unchanged.

## Product path
The Residents panel captures a private checkpoint and compares no dispatch, immediate dispatch, and dispatch after 4 or 8 seconds over a fixed 480-tick horizon. Source pins are checked with Web Crypto, authored target coordinates and resident identity are validated, and every event boundary is checked against an uncached isolated replay including exact checkpoint bytes. Each result includes terminal position-derived distance and whether a call-arrival log event is present. The latter is not proof of arrival at the selected target. Results are marked historical, non-authoritative; no approval/commit mechanism. The browser worker has a 15-second deadline, single active request and cancellation on view disposal. No live authority attached to the predictor.

## Executed evidence
- MacBook Pro isolated exact Git checkout, Node v26.13.0; original locked dependencies reused only for read-only checks, cloned into isolated checkout for build. Typecheck and changed source ESLint passed. Prettier applied.
- npm test: 203/203 script + 108/108 TypeScript tests = 311/311. The new focused real-WASM case independently replays all four alternatives, tests invalid resident and corrupted grid, checks byte-exact unchanged live save and empty task history. Earlier negative test failed on incorrect expected rejection string; repaired by explicit preflight before evaluation.
- Actual fixture at tick 15, root 724a53e1da176d39: no dispatch / now / +4s / +8s terminal distances 7.493 / 4.950 / 3.077 / 1.398 m, terminal hashes 37f489fe91b031d8 / 8933b49e54062837 / 9695a89b397adbd8 / 3c82a2a48b48fa15. 1,560 fresh + 360 reused ticks = 1,920 logical ticks; independent replay adds 1,920 ticks. No net product speedup claimed.
- Existing research benchmark re-run against portable module on exact pre-format executable 7d343b9e8af3611637e161aa5d4f4134bc1abe3d: 864 exact event states, 9,083,080 exact state bytes, direct replay exact, same-tick changed-root invalidation, 8 alternating paired samples median 630.2893 ms uncached vs 85.6014 ms DAG (7.36x). This is a separate 48-branch two-request research workload, not the four-alternative browser latency.
- Vite production bundle build exit 0 (without DB migration); worker bundle emitted. Third-party module-level use-client warning retained.
- Real headless sandbox-requested Chrome on loopback production preview: 4 alternatives shown, exact uncached replay label, flight digest unchanged c2849eb362970dab, live command count 0, persisted journal receipts/events 0, continued rendering, page errors []. Browser result for School at captured tick 14: distances 1.51 / 1.19 / 0.31 / 0.00 m. Local preview stopped.

## Remaining
No deployment, GPU frame time or independent Linux/UpCloud qualification. This product path previews four bounded alternatives and is not dynamic resident+flight joint collision physics, autonomous model promotion, new SAMPO/GENOME/MicroFusion integration, or a million-agent system. No new paid resources or remote worker allocation. No claims beyond the tested workloads.
