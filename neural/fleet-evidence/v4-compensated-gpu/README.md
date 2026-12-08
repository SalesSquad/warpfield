# Compensated physical GPU fleet — 2026-12-08

Source executed: 3962071b23668117561511762b632fafb48dd307 (fleet_worker.py blob a18676e04b1a678d3908556262da20a3d91a73a4). Incumbent weights SHA-256 106db8101d0fd7f3c6119b2730f26cd64daf518eb89150d1bc8e6428630a6cb1. Both independently fetched the same source/data; 768 synthetic training rows, seed 20261281, disjoint ranges [0,384) on MacBook Pro M5 Pro and [384,768) on Mac mini M6. MLX 0.32.4, NumPy 2.5.5, Python 3.13. No new paid compute; Mini used the normal package repository because MLX was not cached. Air listed online but command timed out; excluded rather than counted as executed. Manual RDC admission, not a Conductor lease or unattended worker dispatch.

Reused existing Warpfield full-model objective and Nexus gradient reducer (Agents d2f69b839c3f9258672483a9c667e189bafd950e; reducer SHA-256 79b8d1aeea330e9c25ca4db1ab63e39e6d6a4ad6ae54babd564ee0a2ceeb0ca9). GENOME V6 Conductor #492 motivates resident buffers/pipeline, but does not implement Warpfield's model. MicroFusion V7 SAVI #83 is a separate rendering backend, not a compatible gradient implementation. Do not claim either direct integration.

Original MLX GPU relative L2 0.012564398106634489, loss error 0.0014538428746986131 on both devices: rejected. Compensated GPU uses FP16-representable high part plus residual with four FP32 matrix products and host-side exact existing activations/loss/accumulation. This is not a GPU-resident graph or a speedup. Measured full-shard GPU compute slower than NumPy on both hosts. Backend is explicitly opt-in; regular auto-selection unchanged. Validation is empirical and source-bound; future out-of-distribution gradients must be qualified again.

Reproduce each device (with its actual WORKER, START and output paths):
```sh
uv run --no-project --python 3.13 --with mlx==0.32.4 --with numpy==2.5.5 python neural/fleet_worker.py shard --weights src/lib/neural/weights.ts --source-sha 3962071b23668117561511762b632fafb48dd307 --worker WORKER --total 768 --seed 20261281 --start START --count 384 --id WORKER --backend mlx-gpu-compensated --out RECEIPT.json
# CPU oracle: same command with --backend numpy.
# Use the original pinned reducer:
node neural/fleet_reduce.mjs /path/to/training-gradient-reduction.mjs src/lib/neural/weights.ts neural/fleet-evidence/v4-compensated-gpu/plan.json /tmp/gpu-candidate.ts /tmp/gpu-master.json /tmp/gpu-update.json neural/fleet-evidence/v4-compensated-gpu/pro-mlx-gpu-compensated.json neural/fleet-evidence/v4-compensated-gpu/mini-mlx-gpu-compensated.json
```

Actual 170,928-dimensional reduction across 21 blocks: relative L2 1.2705949213953125e-6; relative loss error 1.5541894272482737e-7 vs same-range CPU references. Missing shard rejected (incomplete_round), no candidate written. Candidate changed 90,482 parameters before quantization; two 1,024-row synthetic holdouts have identical measured GPU/CPU candidate classification/token metrics, no improvement over incumbent and slightly higher loss. Candidate not promoted. Raw gradient receipts, plan, matched CPU/GPU updates, exact candidate and qualification are preserved here. No server deployment, independent human holdout, external GPU rental, GPU speedup or product model quality gain claimed.
