# Adaptive resident kernel selection — 2026-12-09

Base e090e6c2e4f320f59b5a1be5916505c70f37cef6 (#36).
Existing original and SAVI component-path Rust/WASM predictors, identical
immutable source pins. Browser TypeScript control boundary only; no new
simulation engine, GPU kernel, code generation, Conductor allocation or
live authority. Each adaptive session compares the same captured bytes and
events using two privately owned prediction graphs, alternating order.
Match every ordered receipt and every state byte; independently verify the
candidate with the existing original-source verifier. Mismatch refuses
the forecast and faults the session. Only matched nonzero fresh-work
samples with valid timer resolution count. Three matched observations,
all with >=10% advantage, are needed to select a route; retain incumbent
on ties/mixed evidence. Maximum four paired requests, then drop losing
graph and expand surviving graph to original single-graph budget.
Combined retained predictor graph cap is unchanged (512 entries and
32 MiB each during calibration; 1024 and 64 MiB afterward). Additional
WASM instance and transient trace buffers do increase peak process memory;
not a measured RSS cap. Original verifier/reader are unchanged. Session
local only, not a persisted or general cross-device performance claim.
Tuning is explicit opt-in in the existing resident forecast UI; switching
mode discards resident session only, preserving survey session. Normal
forecast path stays fixed and does not perform paired probes.

M6 AC, actual pinned CPU WASM. 20/20 timeline tests pass including
policy boundaries (synthetic timer values), full trace byte/receipt
mismatch rejection, actual six-request adaptive session (24 alternatives
exact), warm repeat zero new prediction/verification ticks, single-route
fallback when candidate unavailable. Actual product test selected no
winner, retained incumbent. Six alternating paired 12-request sessions:
48 alternatives per session, every output matches fixed candidate.
Median execution fixed 1211.6917915 ms vs adaptive 1451.442729 ms
(+19.79%), setup separately 51.7235 vs 71.0118335 ms. All six sessions
inconclusive. Raw receipt includes timing pairs and selections. No
speedup claim; negative result is the reason tuning is opt-in. The
timing compares full session forecasting incl verification and terminal
projection, excludes rendering/network; not a generalized latency bound.
Typecheck, changed-file ESLint and production build pass; migration
skipped because DATABASE_URL absent. No independent Linux/GPU run.
Previous #36 extended browser acceptance also finished: four alternatives,
27 exact boundaries, 360 shared waiting ticks, unchanged live digest and
0 live commands/errors. Its receipt is archived separately.

Reproduce:
```sh
node --experimental-strip-types --test src/lib/atlas/timeline.test.ts
WARP_BASE=e090e6c2e4f320f59b5a1be5916505c70f37cef6 node --experimental-strip-types scripts/atlas-adaptive-kernel-bench.mjs /tmp/atlas-kernel.json
npm run typecheck
ATLAS_TUNE_KERNELS=1 ATLAS_EXTENDED_SURVEY=1 ATLAS_BROWSER_CHANNEL=chrome node scripts/atlas-survey-e2e.mjs http://127.0.0.1:19303/atlas
```
