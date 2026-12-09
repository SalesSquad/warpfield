# Verified survey computation memory — 2026-12-09

Base 2380bbd7aa7dd5508b56e80f5df2595f6f258f79. Extends existing shared
resident source factories and Rust World Engine/SAMPO survey schedule,
not a new simulation engine or a new persistent store.

One forecast-worker-local memo retains up to four previously compared
survey alternatives for one captured root, with exact root bytes,
tick/hash, full losslessly JSON-encodable cloned journal and plan, exact
flight history, pinned original/candidate source and flight/pack binding.
Bounded root 2 MiB, plan/journal key and retained alternatives each at
most 512 Ki UTF-16 code units, flight history at most 250000 code units.
These are payload bounds, not process RSS bounds. Unsupported nonplain,
nonfinite, sparse, signed-zero or oversized metadata uses full replay.
Only complete successful original/candidate comparison results enter
the memo. Copies on output prevent caller mutation. A changed root,
plan or history cannot hit. New alternatives replay the existing
independent engines; no speculative result or live command authority.
No persistent or cross-worker memory, no new GPU route. Cache covers
verified result alternatives, not arbitrary numerical kernel results.

Product: the existing compare action captures current state. An explicit
"Add/Remove 12-second delay on same captured state" action uses the same
historical capture; the captured tick remains visible. Fresh comparison
is still separately available. Returned root/plan is checked by AtlasView.
Logical exact boundaries covered are distinct from fresh comparisons;
shared waiting ticks are the existing schedule's intra-request work
accounting, not additional savings from the retained alternatives.

M6 AC, pinned original/candidate CPU WASM. 29/29 focused timeline and
causal tests. New actual one-stop fixture: initial 3 alternatives, 21
fresh boundary comparisons; extend to 4, reuse 3 and perform 10 fresh
comparisons vs 25 covered (full fresh independent result identical);
remove added branch, reuse 3 with 0 fresh comparisons. Changed root
misses. Corrupt root, forged plan, corrupt flight asset, bad journal
and duplicate delay rejected. Caller mutation cannot poison memo.
No live state changes. Typecheck, changed-file ESLint, production build
pass; DB migration skipped (DATABASE_URL absent). No timing or GPU
speedup claim; no independent Linux run.

Reproduction:
```sh
node --experimental-strip-types --test src/lib/atlas/timeline.test.ts scripts/atlas-causal-reality.test.mjs
npm run typecheck
ATLAS_SURVEY_MEMORY=1 ATLAS_BROWSER_CHANNEL=chrome node scripts/atlas-survey-e2e.mjs http://127.0.0.1:19304/atlas
```
