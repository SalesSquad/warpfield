# Resident survey ABI reuse — 2026-12-12

Exact base f312457b3b3d8ea539feee02fb94261dcd360eb0; preserves PR #38's independent full-domain test. Reconciled Rust blob 87adcf035a1c49f545def6c36ef1b727c4f2c836. Product WASM Git blob d803e5039116238be1f11d9ec00535cbe75ff9ef, SHA256 bce0fb9cd4da45d5aaeb6f91bf6374a34d9c0c52683d3173429338c14c0aeaae, 409953 bytes. Prior pin ba1ff2c933137ba4433bbb57c909bd5b9142598d74bd7fe67766bd504f8b3a54 retained for replay-compatible history. No physical state, authorization or cross-thread data cached.

Rust 1.100.1, isolated Linux x86_64, owner Artifact Bridge archive SHA256 95f28ed580d4aa686625eb5813276f71e1c2f32e1a1a449c11f3dcb51260495b. Exact donor source and binary inputs restored via GitHub and private Artifact Bridge; no Mac or external API costs.

- CARGO_PROFILE_DEV_OPT_LEVEL=2 CARGO_PROFILE_DEV_DEBUG=0 cargo test --offline --locked --workspace --all-targets: 88 passed, 0 failed. Earlier unoptimized debug and LTO release workspace runs exceeded execution time limits; neither is counted as passing.
- sh scripts/build-warp-wasm.sh: success; existing dead-code warning from World Engine.
- node --experimental-strip-types --test src/lib/atlas/authority.test.ts src/lib/authority/runtime.test.ts src/lib/authority/mission.test.ts: 15 passed, 0 failed; includes prior product receipt compatibility.
- Full rebuilt product WASM baseline vs candidate: 179656 valid and 89828 invalid ABI requests, no mismatches. All getter fields and out-of-range behavior compared. Every admitted mask, selected quanta 1,7,120, twice per request, then zero quantum rejection.
- 12 alternating paired batches, 20000 calls per batch, Node v22.16.0, shared sandbox; timings in ms, no production FPS claim.

| Pattern | p50 baseline | p50 candidate | p95 baseline | p95 candidate |
|---|---:|---:|---:|---:|
| Repeated | 20.481 | 0.478 | 22.094 | 0.556 |
| Mixed | 18.679 | 8.557 | 19.930 | 9.042 |
| Turnover | 15.233 | 14.983 | 28.035 | 16.467 |

The earlier module-only measurement (22.148 -> 0.405 ms) is a separate benchmark. Browser UI, physical GPU and cross-product rollout are not qualified here. No new dependency or scheduler.
