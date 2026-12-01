# Warpfield Neural Engine v2

A complete **task-specific** local neural replacement for Warpfield's former remote clearance/log generation. This is not a general LLM or an independently qualified arbitrary-language autopilot.

- Shared 1,036-feature encoder, 128 and 96 hidden units, four 3-class semantic heads.
- Learned autoregressive decoder with 68 tokens, 23-token maximum, previous-token and position conditioning. Names and flight messages are generated under a finite grammar; log facts are copied from the chart, not generated as unconstrained facts.
- 170,928 trainable parameters; MLX GPU training from random initialization on Apple Silicon. Browser weights are int8-stored and dequantized to float32 (not an INT8 compute claim).
- Browser runs the weights directly; no remote inference, API key, or network model request. The explicit-intent guard can override uncertain or conflicting actions. The receipt exposes model and backend. A deterministic local fallback maintains course when inference fails. Local system speech is optional; text is always available.
- Core ML Encoder and Decoder packages use the same exported weights with FP16 compute. Native model prediction and parity were verified with CPU+ANE allowed; both single-request and batch-128 compute plans preferred CPU. BatchEncoder and BatchDecoder are also included; export and verify with export_batch_coreml.py and verify_batch_coreml.swift. ANE hardware execution is not established by the public Core ML receipt. A separate direct private-API research route now executes all five dense matmuls via the source-pinned ANE Lab bridge (see ane-direct-receipt.json and verify_ane_direct.py). CPU handles bias, ReLU, features and constrained decoding. Direct ANE is slower than the matched NumPy CPU reference for this small batch; not an App Store runtime.
- Training and heldout language surfaces are synthetic. The first disjoint-lexicon result was negative (see baseline-v1.json); v2 trains on the first development holdout and uses a new phrase/frame holdout. Raw v2 joint navigation accuracy remains below deployment criteria for unrestricted steering. The explicit lexical guard is intentionally conservative and may override or reject unfamiliar wording. The linear ridge baseline is recorded; no claim that the guarded neural model beats the guard itself.
- The web renderer now consumes accepted Rust/WASM flight poses and displacements. Sector names describe fictional game events, not verified 3D destinations. Native application integration is not yet implemented.

## Reproduction

Use an existing isolated MLX environment (verified version 0.32.4).
Run `python neural/train.py`, then `python neural/reference.py`. The latter reconstructs the serialized weights independently using NumPy and emits reference logits. `npm test` exercises the browser runtime. `python neural/export_coreml.py` requires Core ML Tools 9.0. Compile and run `xcrun swiftc -O -parse-as-library neural/verify_coreml.swift -o /tmp/warpfield-verify-coreml && /tmp/warpfield-verify-coreml "$PWD/neural"`.

## Reuse sources

- ANE Lab: SalesSquad/ane-lab@0060ad7bf54517340d31ce7be8f955226d8743d0; documented physical FP16/INT8 and hybrid inference methods, see benchmarks/evidence/2026-11-28/README.md. The music trainer at that revision initializes the private bridge but still uses CPU for its MLP; do not cite it as ANE MLP training proof.
- Apple: https://developer.apple.com/documentation/coreml/analyzing-a-core-ml-model-s-performance-in-xcode
- NVIDIA BioNeMo cuEquivariance: relevant to future spatial SO(3)-equivariant policy architecture, not this text model. The connected NVIDIA Companion Cloud reports no active GPU execution. No GPU/ANE private API inference claim from plugin documentation.
- Knowledge OS Astra dossier: project portfolio-ascension / knowledge_os / digest 0c91a2d577127a76a2a34666fe58c47c52eaf6800399fa7606d5ba7ee48b9d4d. Apply matched compute, independent holdouts, quantization parity and retained negative findings.


## Product verification

Production-preview Chromium E2E exercised the trained model for clearance and log, recorded the sector only after motion completion, and observed zero external AI provider requests and zero page errors. See browser-receipt.json. Full test suite: 197 script tests + 76 TypeScript tests; lint, typecheck and production build passed. Native Core ML parity is against the same source weights.


## Direct ANE and live Rust authority (1 December 2026)

Reused the bridge source from GENESIS physical ANE PR #19, pinned to
`SalesSquad/ane-lab@4507615acc18f6b49d4c23deea40278e13cce7b8`, SHA-256
`3e914dad5da810f736535dc85a2dab80a83f2642223e28ac2c8d1a7e7357925a`.
`verify_ane_direct.py` compiles five padded fixed-weight convolution kernels
once and dispatches the actual deployed model matrices. 155 dispatches accepted,
64 synthetic inputs, four action heads and decoder top-token parity 100%,
relative L2 below 0.00036. This is native research inference, not an App Store
execution backend. The direct ANE route is slower than the matched NumPy CPU
reference; retain the negative speed result.

Build the WASM adapter with `sh scripts/build-warp-wasm.sh` (Rust 1.98.1).
Native and WASM replay 3,600 identical control frames to digest
`44f22b604faaa663`. The built browser product loads the WASM asset, sends
human/neural steering through accepted Rust steps, renders their physical
displacement and orientation and projects the chart from world coordinates.
Motion receipts carry start/end tick, digest and end position. 25 Rust tests,
197 script tests, 79 TypeScript tests, lint, typecheck, production build,
neural E2E, legacy agent E2E, desktop/mobile smoke, and unavailable-WASM
fail-closed test passed. See the exact receipts in this directory.

GPU access observation: the existing Verda CLI VM/container listing returned
OAuth request timeouts; unauthenticated API root probes from the other two
Macs returned HTTP 503. NVIDIA Companion Cloud reports no connected GPU
execution. Existing HF jobs list returned no active jobs; existing private
ZeroGPU specialist endpoint returned 503. No new GPU rental or credential
transfer was performed. NVIDIA training remains unverified, not represented
as an executed result. The next GPU training run must use an actually
reachable authorized executor and an independently evaluated checkpoint.
