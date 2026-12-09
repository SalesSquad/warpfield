# GENOME unified execution: survey schedule lowering V1 (2026-12-09)

Base a1eeef787dc8e7916fc6e8d14514ffd1f0616d9c (#35).
Existing warp-wasm Rust authority, original resident and SAVI component WASM
remain the executors. World Engine exact reverse CSR index is vendored
unmodified from 79f99024193b7424c666f931367a2223f3ab5026, blob
e5e987ae7c8a99baaad7a7fdfcc95916da2dc00b, SHA256
8f615b817f45f3a52040baa7fecc1c832af5fb115aa9039055fd5cab4d712663.
Existing SAMPO integer kernel checks shared-prefix demand/work accounting.
Bounded scalar ABI produces sorted branches and checked work totals.
JS adapter independently checks every schedule field before execution.
The original resident and candidate still execute every scheduled step,
compare exact bytes/tick/hash/observations and retain private authority.
No Work/lease/dispatch authority. Conductor Workflow IR remains separate;
the Conductor allocator, shared cross-engine cache and adaptive GPU
selection are NOT implemented in this slice. No general causal compiler.

Product: opt-in 12-second delay in addition to default 0/4/8 seconds.
Default three alternatives maintain exact #35 results, 1440 dense ticks vs
1320 scheduled ticks. Four alternatives 1920 vs 1560 (360 reused, 18.75%
fewer post-flight ticks than independent branches). These are counted ticks
per simulator, not latency or savings against previous three-branch code.
Survey session binds immutable flight bytes/pack and compiles once, still
instantiates a fresh authority per request; repeated bytes compared exactly.

M6 AC, Rust 1.100.1, offline locked release wasm32 build, 409937 bytes,
SHA256 77cdd01fb8d576f22a6e0ff68c936c5c49256e96e5ae6371fb076c09a69c9f10.
Preserve previous flight pin f73a1d4879dc1feb9519d6b60857b9f0505766aa76837e8d71c5bcc7f45373e7
for replay. 23/23 warp-wasm library tests, including 7800 exhaustive valid
small masks plus malformed requests; 18/18 timeline tests including
four-way schedule vs independent 12-second branch, malformed delays,
mutated asset rejection. Actual old/new flight WASM: 413 exact ticks,
prior receipt reconstructed, end digest 59d2b47e227737b4.
Existing #35 vs new session using same new assets: two roots, six exact
alternatives, 42 boundaries; flight compile count 2->1. No latency claim.
Typecheck, changed-file ESLint and frontend/server production build passed.
Database migration skipped (DATABASE_URL absent). No independent Linux,
UpCloud or new GPU compute run, no portfolio-wide runtime claim.

Reproduce:
```sh
cargo +1.100.1 test --offline --locked -p warp-wasm --lib
cargo +1.100.1 build --offline --locked --release --target wasm32-unknown-unknown -p warp-wasm --lib
node --experimental-strip-types --test src/lib/atlas/timeline.test.ts
BASE=a1eeef787dc8e7916fc6e8d14514ffd1f0616d9c
git show "$BASE:src/lib/atlas/survey-futures.ts" > src/lib/atlas/.survey-futures-before.ts
git show "$BASE:src/lib/authority/warp_core.wasm" > /tmp/warp-unified-old.wasm
WARP_BASE="$BASE" node --experimental-strip-types scripts/atlas-unified-survey-verify.mjs /tmp/warp-unified-old.wasm /tmp/warp-unified-compat.json
rm src/lib/atlas/.survey-futures-before.ts
```
