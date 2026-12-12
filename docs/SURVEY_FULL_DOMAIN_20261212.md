# Full admitted survey-domain replay — 12 December 2026

Exact baseline: `54642bb78316a03b289e85fd2e58682a6257200d`. Additive test only, original schedule semantics unchanged. Changed tested blob: `fcc1f1a330286697744f1f6cc719412e94813f9e`.

## Actual isolated Linux qualification

Rust 1.100.1 (20ddd01716a87c0fcf06ae4752d85a4abc15bcdf), x86_64 GNU/Linux. Restored owner-pinned Nexus Artifact Bridge native archive SHA256 95f28ed580d4aa686625eb5813276f71e1c2f32e1a1a449c11f3dcb51260495b; all five component hashes matched archive checksum manifest, manual isolated installer; no network or Mac execution. Five exact Rust donor blobs plus SAMPO Cargo manifest independently matched GitHub. Wrapper imports original survey_schedule.rs and vendor/world-engine/dependency.rs; original SAMPO lib.rs is compiled as a separate rlib (integer and distance modules unmodified).

- Before extension: survey/CSR 12/12 optimized, SAMPO 9/9 optimized, original 7,800 schedule checks.
- After extension: 13/13 debug (1.84 s) and 13/13 optimized (0.23 s); rustfmt check passes.
- Each run: every nonzero mask at 1..16 steps and quantum endpoints 1,120. 179,656 admitted schedules; 1,153,212 exact synthetic branch-state comparisons; 82,452 over-budget masks rejected; 17,166,668 independent fresh transition calls vs 11,418,220 shared-prefix transition calls, 5,748,448 avoided. This is measured work in a deterministic synthetic receiver, not flight physics, production performance, full workspace or every intermediate quantum.
- Log SHA256 optimized 05153843c60fe46f688b3d676f9facd947d18e37d8f097b5785c2dce3a4162e7; debug 3a37f35bf28d39f6f8d83a1160ff985d08d26b2c385cea9aee2d658a589e3471; SAMPO 771efa95d4ed466be7bdf50f87ed10865b55bed53795552d050ad4a7e836413e.

## Reproduce

From the repository root, an isolated focused harness (no new dependency):

```sh
ROOT="$PWD"
T="$(mktemp -d)"
printf '#[path="%s/vendor/world-engine/dependency.rs"] mod survey_dependency;\n#[path="%s/crates/warp-wasm/src/survey_schedule.rs"] mod survey_schedule;\n' "$ROOT" "$ROOT" > "$T/verify.rs"
rustc --edition=2024 --crate-name sampo_math --crate-type rlib -O vendor/sampo/crates/sampo-math/src/lib.rs -o "$T/libsampo_math.rlib"
rustc --edition=2024 --test -O "$T/verify.rs" --extern sampo_math="$T/libsampo_math.rlib" -o "$T/verify"
"$T/verify" --nocapture
```

Source reuse: [Knowledge OS current routes](https://github.com/SalesSquad/Taskupankki-Notes/blob/main/wiki/projects/warpfield/state.md) and [existing SafeRL Ω V8 recipient](https://github.com/SalesSquad/agents/tree/main/research/rl-native-convergence-20261210/saferl-omega/unified-v8). No production gate or universal speedup claim. No new UpCloud job, WASM rebuild, browser/device or consumer deployment. The live graph owner writer remains separate.
