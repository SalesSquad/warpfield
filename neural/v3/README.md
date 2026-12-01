# Warpfield Neural V3: portable long-run campaign

V3 is a substantially larger conditional causal Transformer, not a general LLM claim. It learns a typed navigation plan (execution/abstention, yaw, pitch, mood, speed, boost, duration), multilingual communication and chart-grounded log counts/text. Training rows are generated deterministically on demand from semantic composition, corrections, negation, ambiguity and prior state in English, Finnish and Swedish. Validation uses separate surface-form families. The old production-facing v2 weights remain unchanged.

`train_v3.py` has the same parameter layout, FP32 master/moments, deterministic step-indexed batches and explicit SGD/AdamW update across MLX and PyTorch. CPU/CUDA are selectable only on eligible hardware; no CUDA installation or external provider inference. Cross-device numerical parity must be measured, not presumed. Checkpoints use the existing private UpCloud object store through a narrow campaign prefix, no new credential or infrastructure. Each upload is byte-readback verified; resume by exact object key and hash, with the original config, seed, batch and step budget. One writer per candidate lane. The original Nexus/Conductor owner can allocate independent candidates or resume a stopped lane on any compatible admitted host; this file is not a new orchestrator.

Acceptance: compare exact autoregressive typed-plan accuracy (not only teacher-forced tokens), navigation-axis/mood joint, abstention recall, grounded log count, independent holdout, quantization and real Rust/WASM E2E before promotion. The synthetic heldout is not general-language evidence. No promise of speedup or quality gain without measured results. Full open-loop log text and native integration remain separate acceptance work.

Example:
```sh
python train_v3.py --backend mlx-gpu --precision bf16 --width 512 --layers 8 --heads 8 --ff 2048 --batch 16 --steps 12000 --max-seconds 14400 --source-sha EXACT --lane large-apple --storage-python 'uv run --offline --with boto3 python'
python train_v3.py --backend torch-cpu --width 256 --layers 6 --heads 4 --ff 1024 --batch 16 --steps 8000 --max-seconds 14400 --threads 6 --source-sha EXACT --lane medium-cloud
```
