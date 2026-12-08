# Resident GPU Runtime V5 — 2026-12-08

Executed source b3726e378162dd3261808b863f9c5a775cb3959b; resident_gradient.py blob 3e401fd89b5828eb36ab8597b2327a34317ca042, fleet_worker.py blob 2c471a3d808de2f59bdf78203310202abaec6c48. Original weights SHA-256 106db8101d0fd7f3c6119b2730f26cd64daf518eb89150d1bc8e6428630a6cb1. Both physical devices independently read the same source and weights, MLX 0.32.4 / NumPy 2.5.5 / Python 3.13. MacBook Pro M5 Pro, Mac mini M6. Manual bounded RDC admission, no external paid compute, no Conductor lease. Air excluded (previous command timed out). No direct SAVI or GENOME library integration.

## Implementation and safety

ResidentGradient retains an immutable checkpoint copy and position/class tables in MLX, compiles the complete forward/loss/manual backward graph for each batch shape and reuses it across calls. Four compensated matrix products retain V4 numerical approach. Host validates finite inputs, supported batch shapes and label ranges; result readback occurs only at the end of the gradient graph. No per-matrix-product NumPy synchronization. MLX unified memory is not discrete GPU VRAM; no physical allocation, residency/eviction or memory-bandwidth guarantee is claimed. No preallocated independent command-buffer ring or overlap of multiple gradients. FP64 host accumulation at shard boundary and original source-bound Nexus reducer unchanged.

Explicit backend mlx-gpu-resident, default batch 128, permitted 32/64/128/256 and short final batch. Existing automatic backend selection unchanged. Explicit --no-gpu rejects all explicitly selected GPU backends. Before shard execution, first actual batch of each distinct shape is qualified against the CPU oracle (relative L2 and loss both <0.001). Subsequent batches are input/output checked but not individually CPU-certified; aggregate evidence below tests one real synthetic round, not arbitrary future checkpoints. MLX absence fails closed for this route.

## Actual qualification

5/5 Python tests passed on each host (10 executions), no skips. Tests include 32/64/128/256 and tail shape, exact repeated result, rejection of NaN/label range/mask/empty batch, reuse after refusal, checkpoint copy isolation. Benchmark 2 hosts × 4 batches × 3 routes × 12 samples = 288 timed calls. Rotated matched input order, warmed shape compilation; includes per-call input validation and final readback; not cold startup or full shard latency. Nearest-rank p95 is maximum of 12. Raw timing samples retained. CPU and compensated GPU are actual existing implementations, not extrapolated. All 24 host/batch/backend scopes meet gradient/loss numerical thresholds; largest resident relative L2 1.0918534867114237e-5. At batch 256: M5 Pro CPU 3.575 ms, compensated 10.469 ms, resident 2.279 ms median; M6 CPU 31.598 ms, compensated 50.629 ms, resident 10.307 ms. M6 resident beats CPU median and p95 in all four scopes; M5 Pro fails CPU p95 non-regression in all four. Latency review advisory only, no automatic promotion. Device/system load not isolated; no cross-device hardware performance ranking.

Two actual disjoint 384-row resident GPU shards, 128 rows per batch, 768 total; all 170,928 model parameters reduced across 21 blocks using original Agents reducer at d2f69b839c3f9258672483a9c667e189bafd950e (SHA-256 79b8d1aeea330e9c25ca4db1ab63e39e6d6a4ad6ae54babd564ee0a2ceeb0ca9). Missing shard rejected without candidate. Aggregate relative L2 1.4981467623535174e-6 and relative loss 1.4292785153288887e-7 vs existing V4 CPU receipts on identical data/weights (64-row CPU batching vs 128 GPU). Candidate 90,480 changed parameters before quantization; neither 1,024-row synthetic holdout improved, slightly worse loss; no promotion. Incumbent unmodified. No production deployment, independent human holdout, external GPU, or independent Linux qualification.

## Reproduction

From exact executed source, on each Metal host:
```sh
uv run --no-project --python 3.13 --with mlx==0.32.4 --with numpy==2.5.5 python -m unittest discover -s neural -p 'test_*.py' -v
uv run --no-project --python 3.13 --with mlx==0.32.4 --with numpy==2.5.5 python neural/benchmark_resident_gradient.py --weights src/lib/neural/weights.ts --source-sha b3726e378162dd3261808b863f9c5a775cb3959b --out BENCH.json
uv run --no-project --python 3.13 --with mlx==0.32.4 --with numpy==2.5.5 python neural/fleet_worker.py shard --weights src/lib/neural/weights.ts --source-sha b3726e378162dd3261808b863f9c5a775cb3959b --worker WORKER --total 768 --seed 20261281 --start START --count 384 --id WORKER --backend mlx-gpu-resident --resident-batch 128 --out SHARD.json
```
For archived reduction, retrieve the exact reducer above and verify SHA, then:
```sh
R=neural/fleet-evidence/v5-resident-gpu
T=$(mktemp -d)
node neural/fleet_reduce.mjs /path/to/reducer.mjs src/lib/neural/weights.ts "$R/plan.json" "$T/resident-candidate.ts" "$T/resident-master.json" "$T/update.json" "$R/pro-shard.json" "$R/mini-shard.json"
PYTHONPATH=neural uv run --no-project --python 3.13 --with numpy==2.5.5 python "$R/qualify.py" "$T"
```
The archived qualification script writes qualification.json in the evidence directory; run in an isolated checkout. Hashes bind source and data, not cryptographic device attestation. Test output and benchmark receipts are preserved here; no independent reviewer signoff claimed.
