# Adaptive GPU Fleet V6 — 2026-12-08

## Executed sources and scope

Worker source 22f574ea971270c41d6e46f669370d7d9df39879; resident_gradient.py blob 6938e6907570f78560135882c2cb68ed8eb9a128; fleet_worker.py f76bc32ae117ed3a5d3efe3122a390ead8d2efcc; benchmark_fleet_pipeline.py 53d6081473fae6b15a8b6ca634cf8a35a6547495. CPU fallback profiling and advisory adapter source 8b10baddc5d27a1c8ee33486f5071582c2074963. Both actual Mac devices used the same worker source, original checkpoint SHA256 106db8101d0fd7f3c6119b2730f26cd64daf518eb89150d1bc8e6428630a6cb1 and dataset SHA256 0e9f838ab6cd1d7ff97f9d958b93cf1639589df08253e737c9423224ca2bd4dc. MLX 0.32.4, NumPy 2.5.5, Python 3.13. Direct manual RDC worker admission under owner's bounded task, not live Conductor allocation, lease or dispatch. No additional paid resources or cloud model execution. GPU phase was completed before subsequent battery observation; after observing battery on Pro, no further GPU run there.

## Implementation

- ResidentGradient.accumulate uses MLX async_eval for depth >1, bounded pending results 1/2/4/8, ordered final readbacks and the same FP64 host accumulation order as serial. On exception synchronize GPU before session reuse, reject empty results and invalid depth. This uses actual asynchronous submission, not proof of device kernel overlap or physical independent command buffers. Single calling thread; not a thread-safe multi-tenant service.
- Explicit worker --resident-depth, default 1. Existing automatic route selection unchanged. No-GPU route rejects explicit GPU backend and non-default pipeline depth requires resident mode. Existing shape qualification retained.
- Source-bound measured profiles and the exact existing Nexus planner (Agents d2f69b839c3f9258672483a9c667e189bafd950e; training-elastic-round.mjs SHA256 5133b37878a9cb82af0374e95d208ceea222894832e31ab4a8900ea333d02069). Manual advisory adapter checks source, model/data hashes, measurement digest, freshness <=120s, sample statistics and numeric thresholds, measured route choice, unique slots, bounded range, power and manual scope. It cannot grant dispatch or optimizer authority. Raw device observation hashes are independently checked in replay tests; health, transport and manual admission are caller assertions, not provider attestations. No separate allocator, queue, ledger, scheduler or paid provider.
- The owner Conductor GPU admission documentation at 9db6bed1d367fb1779da246bb008aa75c1201930 (docs/engineering/GPU_FLEET_ADAPTIVE_V2_20261207.md and GPU_FLEET_ADMISSION_20261207.md) distinguishes advisory profile qualification from live owner ledger and provider authority. This implementation preserves the boundary but is not yet a live Conductor integration.

## Measured pipeline

Initial matched warmed full-round campaign: 2 hosts × 5 routes × 8 samples = 80 timed full-round calls (each covers 768 rows in 6 × 128 batches). Plus fresh M6 40 full-round calls and Pro CPU-only 8 calls. Depth 1/2/4/8 bitwise equal in deterministic regressions including a short final batch. All 7 Python tests passed on each host (14 executions, no skips). Each original full-round benchmark uses rotated route order, same data, warmed graph and final readbacks. Empirical p95 is maximum of eight samples. No cold setup/transfer/lease, and no energy or isolated host-load guarantee. Initial M5 Pro CPU 11.310 ms, serial GPU 8.927 ms, selected depth8 5.341 ms median; p95 12.067/9.142/5.755 ms. Initial M6 CPU 91.917 ms, serial GPU 33.925 ms, selected depth8 16.483 ms; p95 92.909/37.680/19.481 ms. Full-round relative gradient L2 1.5191846327356144e-6 for all depths on both devices. Fresh M6 measurement selected depth4; no automatic persistent device preference.

## Actual adaptive hybrid round

Fresh measurements and read-only observations, raw hashes in manual-admission.json: Pro battery 100%, 28% system-wide memory free, 48 GiB disk free; Mini AC, 81%, 20 GiB disk free. No recorded thermal warning on either, not thermal sensor attestation or measured allocatable GPU memory. Operator bounded Pro CPU scope at 2 ×128 rows and Mini AC at 6 ×128 rows. Original planner allocated Mini 512 (range [0,512), depth4) and Pro 256 ([512,768), CPU only). Original plan estimates compute-only 28 ms and 6 ms; observed worker computeMs 612.713 and 184.869 ms respectively; do not treat these as matched end-to-end speedup or promise. Cold session, host load, and timing path require further investigation. Both actual receipts bound to selected routes. Reused original Nexus reducer (SHA256 79b8d1aeea330e9c25ca4db1ab63e39e6d6a4ad6ae54babd564ee0a2ceeb0ca9) over 21 blocks, 170928 parameters. Independent full-data CPU run on Pro (not independent hardware or Linux) compared to aggregate, relative L2 1.1398386315521267e-6, relative loss 1.5920064759236275e-8. Missing shard rejected without creating candidate. 90,481 parameters changed pre-quantization; 2048 synthetic heldout rows did not improve, loss slightly worse, candidate rejected. Incumbent unmodified. Source and receipt hashes do not constitute device attestation. No live Conductor ledger, authenticated source-owned runtime observations, autonomous retry/reallocation, UpCloud route, independent Linux model execution, GPU memory budget, full product release or production model gain claimed. Current session has no authorized direct UpCloud execution tool; existing local forge-upcloud-build helper documents a narrow Forge Rust build route, not generic Python worker permission. Do not repurpose that route.

## Replay

From repository root, exact pinned original planner/reducer available from the authorized Agents repository:
```sh
R=neural/fleet-evidence/v6-adaptive-fleet
NEXUS_ELASTIC_PLANNER=/path/to/planner.mjs node --test neural/adaptive_fleet_plan.test.mjs
ASOF=$(node -p "require('./$R/plan.json').input.asOf")
node neural/adaptive_fleet_plan.mjs /path/to/planner.mjs "$R/manual-admission.json" /tmp/v6-advice.json "$ASOF" "$R/pro-fresh-profile.json" "$R/mini-fresh-profile.json"
cmp "$R/plan.json" /tmp/v6-advice.json
T=$(mktemp -d)
node neural/fleet_reduce.mjs /path/to/reducer.mjs src/lib/neural/weights.ts "$R/plan.json" "$T/v6-candidate.ts" "$T/v6-master.json" "$T/update.json" "$R/mini-shard.json" "$R/pro-shard.json"
PYTHONPATH=neural python "$R/qualify.py" "$T"
```
Replay uses historical asOf, not renewed admission. Six Node tests including exact replay, stale/future/mismatched receipts, false timing/parity/route, battery, capacity, manual authority, and original 20,000 scenario exhaustive planner self-test (93,490 assertions; 10,634 complete and 9,366 deferred). No provider calls. No auto-activation. Fresh CPU-only profile uses two 64-row calls per quantum to match worker CPU batching; actual GPU uses 128. Archived verification writes qualification.json, run in isolated checkout.
