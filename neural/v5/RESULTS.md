# V5 / V5.1 — executed continuation, 2026-12-01

## Own models

Direct contextual planner: 307,064 parameters, 30,000 authored-generator rows, 1,500 lexical validation rows, 400 pretraining steps and 2,520 full-model optimizer steps over 14 epochs. Selected epoch 7 on validation, not test. Training source a8770a9c3deffb8fd3375654f2931f46d6ecf0e4. Comparator NameError after training repaired by recovery source f77cdad246b5522b375bc656d928b4a1737093e5; selected artifact re-exported byte-identically from original checkpoint, no retraining. Exact optimizer state archived in existing private S3 with full byte readback; see evidence/optimizer-storage.json (despite object suffix, serialization is torch.save).

V5.1: two matched 224,213-parameter semantic classifiers, each 1,500 training steps, 15,102 augmented training-only atoms (1,988 clean bank rows), original frozen E5 revision 614241f622f53c4eeff9890bdc4f31cfecc418b3 used during training only. Validation selected steps 900 / 1300. The explicit V4 scope grammar and grounded fact copy remain deterministic; this is not pure learned parsing.

| Arm | Common exact nav (163) | Common two-leg (36) | New exact nav (622) | New two-leg (151) |
| --- | ---: | ---: | ---: | ---: |
| V5 direct | 52.15% | 27.78% | 51.61% | 33.11% |
| V5.1 supervised | 70.55% | 25.00% | 71.06% | 31.79% |
| V5.1 distilled | 72.39% | 55.56% | 76.85% | 60.93% |
| Expanded char linear + grammar | 71.17% | 36.11% | 73.47% | 40.40% |
| Expanded frozen E5 linear + grammar | 79.75% | 80.56% | 85.37% | 87.42% |

On the 57-row authored challenge V5.1 distilled nav 26/42, two-leg 2/6; one wrong clearance on nine requested abstentions. No general-language or safety claim; no model promotion. The new-compositions suite uses fresh compositions of existing synthetic HOLD vocabulary, not a fully novel lexical distribution or blinded human data. Distillation improves paired student arms at the same training-step budget but does not beat the strongest frozen-encoder system. Teacher-free and direct models remain preserved. V5 inference uses only our weights, with no E5 or network dependency.

## Actual runtime

Node execution on MBP: standalone browser-compatible direct and atom runtimes, not integrated into or deployed in the product UI. Direct planner logits max error 1.3352e-5 on 12 rows, matching PyTorch typed outputs. Common suite Python/JS actions match exactly for all three artifacts. 199 nav/mission cases per arm, each submitted to the exact Rust/WASM binary. Direct 44,160 accepted ticks; distilled 44,880 accepted ticks and 140/199 matching physical end digests. A technically valid command can still be semantically incorrect. Mood is presentation-only; the research runner is not a production authority bypass. Three focused runtime tests passed. No full application regression, physical iOS, ANE or CUDA qualification in this increment.

## Spatial learning

Reused original V3 actual WASM trajectory producer and NumPy full-gradient network. 13 bounded controller variants (original plus 12 tuned candidates), 1,024 training goals / 256 validation goals, 13,312 / 3,328 simulated controller episodes. 240 training epochs, 3,840 optimizer steps, 5,837 trainable parameters; selected epoch 205 by validation mean cost. Selected weights SHA256 f8dc9c738d92efaa410e5bde5ee8aa23240b1660c125fab0681af4ee47897cc8. Source f77cdad246b5522b375bc656d928b4a1737093e5. Train and first test Mini; portable goal runtime source 89c1ce9e3243d686676e412772c8669fd0738e26 and independent new seed on MBP. All 1,024 held-out goals reached by learned selector, static baseline and original teacher. Mini test mean ticks 132.1504 vs static 137.4688 and original 139.0762. Independent MBP test mean ticks 129.4707 vs static 134.2285 and original 138.2715. Versus static: 269 wins/45 losses/198 ties, mean 4.7578 ticks saved; paired bootstrap 95% interval [3.7051, 5.8398] ticks. Oracle uses all 13 full rollouts: 125.3047 ticks. Selection is learned; control itself is conventional. No superiority over every possible policy, no total-latency, energy or real-world navigation claim. Portable runtime matches original selector and selected per-episode outcomes. Existing V3 spatial networks retained; no new Acorn FFI integration.

## Reproduce from this exact tree

```sh
node --test neural/v5/runtime.test.mjs neural/v5/goal_runtime.test.mjs
node neural/v5/pilot.mjs neural/v5/artifacts/own-planner.json src/lib/authority/warp_core.wasm neural/v5/evidence/parity.json
node neural/v5/pilot.mjs neural/v5/artifacts/distilled-atom.json src/lib/authority/warp_core.wasm neural/v5/evidence/distilled-fixture.json
node neural/v5/spatial_select.mjs verify src/lib/authority/warp_core.wasm 20261234 512 neural/v5/artifacts/spatial-selector.json
```

All existing production-facing v2 weights and V3 running lanes were left unchanged by the V5 work. No new paid services, user data or external model calls. No claim of completed V5 world memory, general learned planning, continuous online learning or product cutover.
