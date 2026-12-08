# Resident runtime modernization — 2026-12-09

Base da4faa85510aebb7c35dd890b202c06a72ad3a8d (includes #29 SAMPO integration).
In-place change to existing resident DAG and independent verifier; no new
runtime or production authority. Private current-state tracking skips a
restore only if complete tick/hash/byte state matches. Actual restores
still round-trip and compare every byte. Source-executed state and original
verifier remain separate. The owned WASM adapter copies save output and
restore input, so redundant copies removed; exported traces remain copies.
Word-lane exact comparisons support unaligned views and partial tails.
Saturated bounded stores clear at a request boundary after an insertion
could not fit; no extra capacity, no stale result acceptance. This is
whole-store reclamation, not LRU; oversized working sets may thrash.

Focused verification: seven causal tests (including 4,950 single-byte
mutations across sizes 0–99, arbitrary offsets, same-root zero restores,
saturation recovery and preexisting tamper cases); 13 timeline/product
tests; TypeScript typecheck and targeted ESLint. No full matrix or new
browser/device run, original compiled binaries and asset pins unchanged.

Actual pinned candidate and original verifier, 36 authored requests,
144 branches, 684 exact event states, eight alternating paired timings
on the existing M5 Pro. Fresh simulation/verification ticks unchanged
(10,560 each); restores 78+112 -> 55+57. Median 374.5085835 -> 261.8969375 ms
(30.07% reduction); host load varied, raw samples retained. Includes graph
and verification, excludes initialization, network, terminal projection,
rendering and assertions. No independent Linux/GPU or production latency
claim. Existing source baseline compared in same process.

Reproduce from repository root with Node and pinned checked-in assets:
```sh
BASE=da4faa85510aebb7c35dd890b202c06a72ad3a8d
git show "$BASE:src/lib/atlas/resident-dag.mjs" > src/lib/atlas/.resident-dag-baseline.mjs
WARP_BASE="$BASE" node scripts/atlas-runtime-modern-bench.mjs /tmp/atlas-modern.json
rm src/lib/atlas/.resident-dag-baseline.mjs
node --test scripts/atlas-causal-reality.test.mjs
node --experimental-strip-types --test src/lib/atlas/timeline.test.ts
npm run typecheck
```
