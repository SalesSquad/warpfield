# Resident execution reuse for joint survey forecasts — 2026-12-09

Base 076849a2210e7058295a945634f63eb8da04f3a1 (#34). Existing source-owned original and SAVI component WASM assets unchanged. No new Rust engine.
The forecast worker binds and copies pinned immutable resident assets and compiles source/candidate modules once per survey session. Each request still privately replays original flight history and resident journal; no mutable world state shared across requests. Within a request the two independently owned branch instances are reused after exact byte/tick/hash restore and complete copied task/event metadata. Only a fork bound to the exact parent can be rebased. A failed reset faults the branch. This is an application-internal forecast API, not an authorization boundary for arbitrary callers with access to simulator objects. The production live timeline, original verifier, command rules, pins and journal schema are unchanged.

17/17 timeline/product tests on M6, including two new tests for wrong parent, unrelated timeline, failed restore, exact metadata reset, source buffer mutation after binding and repeated changed roots. Typecheck and changed-file ESLint pass. Production build passes after including omitted sparse checkout neural files; no database migration (no DATABASE_URL). No new Linux/UpCloud run.

Two single-stop requests at different captured roots, six alternatives and 42 exact boundaries. Old source from base vs new worker-scoped session, instrumented actual resident compile and instantiate calls; compile 4→2, instantiate 16→8. Four alternating paired trials including initialization, verification, actual task observations and flight replay; M6 medians 2866.503→2612.661 ms (8.85% reduction). Exact complete returned forecast parity; not a generalized latency claim. No network/rendering in benchmark. Raw receipt in adjacent JSON.

Reproduce from repository root:
```sh
BASE=076849a2210e7058295a945634f63eb8da04f3a1
git show "$BASE:src/lib/atlas/survey-futures.ts" > src/lib/atlas/.survey-futures-before.ts
WARP_BASE="$BASE" node --experimental-strip-types scripts/atlas-survey-resident-reuse-bench.mjs /tmp/atlas-survey-reuse.json
rm src/lib/atlas/.survey-futures-before.ts
node --experimental-strip-types --test src/lib/atlas/timeline.test.ts
npm run typecheck
```

Actual Chrome 158.0.8127.108 on M6: joint forecast and individual forecast in same worker, 23 exact joint boundaries, 120 shared waiting ticks, 0 live commands, unchanged flight digest, frames continued, no page errors. Browser exit 0. Raw adjacent browser receipt.
