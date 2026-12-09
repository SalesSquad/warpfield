# Shared resident execution sources — 2026-12-09

Base 314e25d67aef6e4dcdaea8aafaab085aa44b370e (#37).
Existing ResidentDag source verification now prepares an immutable WASM
factory. One worker-scoped source binding serves survey, normal resident
and adaptive resident sessions. Every graph, verifier and branch still
receives its own fresh WASM memory. No shared mutable state, live
authority, global cache, GPU dispatch, or cross-tenant reuse. Existing
original and SAVI candidate binaries/pins unchanged. Invalid asset bytes
fail closed, and candidate factory cannot create the verifier. Mode
switches retain immutable source factories but not prediction graphs.

M6 AC, actual pinned CPU WASM. 28/28 focused timeline and causal tests,
including 5-request shared-source regression, mutation of caller buffers
after binding, independent simulator memory, candidate verifier refusal,
corrupt input refusal and exact live-state preservation. Typecheck and
targeted lint pass. Old source vs shared source, 5 requests (survey twice,
normal/adaptive/normal resident), 18 alternatives exact. Four alternating
paired trials: resident compile calls 12->2, median 3229.800312 ->
3258.5715205 ms; includes preparation, verification and execution,
excludes rendering/network. No measured latency gain; peak process
memory not measured. No independent Linux/GPU run. Existing adaptive
selection remains opt-in.

Portfolio context reviewed: Knowledge Graph snapshot counts 197 repos,
155 open PRs; snapshot exposes only first 30 PR/repo rows and partial
Work rows. Relevant direct main heads: Conductor 710a2ad92066bb01d4c26443462a5276efe2e20c,
World Engine 1fa3eed458b9f2a69acc56269d8d9f33885312ac,
SAMPO 46a8d916761ad7266510f00f2d0faba2a6b93dd5,
LOOM 2a90931adad99ec516d032143db0ec15a30f815c.
Existing source-reuse work in Conductor and numerical work in World
Engine not duplicated. Warpfield open PR search returned zero. Sandbox
GitHub DNS failed, existing isolated M6 checkout used; live UpCloud
capacity not verified. This is a bounded integration, not portfolio-wide
completion.

Reproduce from repository root:
```sh
node --experimental-strip-types --test src/lib/atlas/timeline.test.ts scripts/atlas-causal-reality.test.mjs
BASE=314e25d67aef6e4dcdaea8aafaab085aa44b370e
git show "$BASE:src/lib/atlas/resident-dag.mjs" > src/lib/atlas/.resident-dag-before.mjs
git show "$BASE:src/lib/atlas/resident-futures.ts" | sed 's@./resident-dag.mjs@./.resident-dag-before.mjs@g' > src/lib/atlas/.resident-futures-before.ts
git show "$BASE:src/lib/atlas/survey-futures.ts" > src/lib/atlas/.survey-futures-before.ts
WARP_BASE="$BASE" node --experimental-strip-types scripts/atlas-shared-resident-source-bench.mjs /tmp/shared-resident-source.json
rm src/lib/atlas/.resident-dag-before.mjs src/lib/atlas/.resident-futures-before.ts src/lib/atlas/.survey-futures-before.ts
npm run typecheck
```
