# Causal Reality Compiler V1 — exact state equivalence and verified transitions

## Implementation and source ownership

Initial base 7dcd516a5ccb0cd63a5755bd52e7feaeeffa62a9 (#21); existing browser integration #20 reused, not replaced with a parallel product. Initial state-graph implementation fa296bd4a51b5a31d5e017870eb1f7124c3d28bc; final measured implementation 068712945018af635a22c24cbc0282e81db4d597. Exact source was independently fetched and benchmarked on M6. Integrated base #22 at 83019a397b649c53da5fd04164a122c4d238a85e, combined tested source 46c6c9ce26d70576a8e967d009e7a933dd8c2f76. Resident graph, forecast and worker sources and resident assets are identical between measured and combined source. Graph blob 528bbd7b864003bd11b332a53d5d5987e72cba7f; forecast blob ba768bfde4e0afcb58871aaa1d0c0148cdc53128; worker blob 1c4892cd55dbad24d8dabf68fdd7737d57309a15. Existing source Rust/WASM simulator remains unchanged by this PR; #22 separately updates flight WASM and its pin. No writes to live authority, no external deployment or DB migration.

- Three actual algorithms share the existing source-bound isolated resident runtime: dense replay, original single-root prefix cache, and exact state-equivalence graph. State identity uses tick/hash/byte length only to find candidates; complete save bytes must match. Event receipts are stored on edges, not merged into state identity. Different histories can converge, including a 120-tick event vs two 60-tick events. Different queued commands at the same tick do not alias. Re-rooting on an already observed state retains its verified successors; unknown roots are independently restored and retained separately. No partial-state reuse across byte-different states, entity-level causal slicing or general causal inference. Bounded graph and edges, cache saturation falls back to fresh execution. Cache does not evict until clear/session disposal; long sessions can lose performance at saturation.
- Separate verifier owns an independently instantiated, pinned original WASM runtime and its own bounded exact-edge records. It restores the root each request, independently executes unseen transitions, compares all receipt fields and full output bytes, and records only verified edges. Reuse requires byte-identical parent and output, same canonical event and complete receipt. No candidate cache trust. On mismatch, clear verifier and fault; no partial success. Refused branches must terminate at their refusal. Source queue success is not proof of command effect or arrival. Previously verified transitions are reused by proof identity, not re-executed on every request. This is a local deterministic verification certificate, not a cryptographic signature or independent physics implementation.
- Product forecast session now keeps its isolated worker/source graph/verifier across sequential requests in one AtlasView, only sends source bytes on first request, disposes or terminates on error, cancellation, deadline or view disposal. Still historical snapshot only, no live approvals, commands or imported state. Browser displays separate previously verified work. Existing pinned source and terminal reader checks preserved. State graph and verifier each bounded to 1024 entries/edges and 64 MiB retained byte payload, plus 64 MiB returned payload per request; object overhead and runtime memory not counted. No persistent cross-device, multi-tenant, or server cache. Existing browser glue is JS/TS around original Rust WASM, not a new Rust simulator.

## Actual cross-host experiment

Original pinned SAVI og-sim WASM 75548b81ff79fbefe17a899cb29ea0bb1e6efd6728ae45d8e3c44b4905d2e53e; grid 48d02adfcf364dbf6fb8d1f3cded4370c8b01b01c3752d1871c38e9bb1eec6c8; world 78208d4754582ba4b70ca55a1a81b96757dd9cb65f573033e740eec84ee10e50. Physical M5 Pro and M6 Macs on AC, Node 26.13.0 / 24.22.1. No GPU compute in resident benchmark; browser uses GPU separately. No new paid capacity or independent Linux/UpCloud run.

Five authored requests, 168 branches total, including converging histories, exact advanced root, one edited call, different queued weather and return to previous root. Same actual game assets and seed. All three routes compare exact receipts and checkpoint bytes; 648 event boundaries, 6,773,894 exact bytes per host additionally checked against separate direct WASM replay. 51,840 dense ticks, 35,280 old prefix ticks, 12,240 new graph ticks; 168/145/49 source commands respectively. Two state joins. Exact advanced and returned roots each need 0 new ticks; one changed branch needs 240. Different queued weather requires fresh work and does not invalidate unrelated states. Verification checks all 648 transitions, executes 12,240 new ticks and 49 commands; remaining previously verified edges reused. Graph 153 states, 1,603,387 payload bytes; verifier 153 records, 3,198,972 payload bytes. No claim on unrestricted workloads, real user traffic or arbitrary root changes. Live browser roots can advance by noncached tick increments; they need fresh simulation.

Eight rotated paired trials on each host, excludes runtime factory instantiation and post-run equality assertions; full-replay timings include full comparison, certificate timings include independent checks. Final medians (ms):
| route | M5 Pro | M6 |
|---|---:|---:|
| dense | 607.637750 | 3697.029875 |
| prefix | 237.188417 | 1533.102834 |
| graph | 92.212062 | 578.554188 |
| prefix + full replay | 847.273020 | 5270.398770 |
| graph + full replay | 702.492188 | 4266.479208 |
| graph + verified edge reuse | 238.221937 | 1567.659313 |

3.56x and 3.36x versus previous prefix plus full replay in this controlled workload. Initial state-only benchmark retained separately (prior source). Raw samples included. No generalized speedup, energy or frame-time claim.

## Qualification

Four focused graph/verifier tests on both hosts, including exact convergence, re-rooting, same-tick queued change, invalid roots, unknown resident, bounded storage, mutation isolation, receipt/hash/byte tamper, missing/truncated branches and incorrect completion flags. Product session test: second identical request requires zero new prediction or verification ticks; advanced exact state reused; live save/journal unchanged. Full npm suite on combined #22 source 207 script + 111 TS = 318/318 no skips/failures; typecheck and targeted ESLint pass. Production build passes, DB migration intentionally skipped. Two consecutive actual Chrome forecasts against combined build, no page errors, live commands zero, flight digest unchanged and frames continue. Browser captured different root ticks, not asserted to hit prior root. Raw receipts retained.

## Reproduction

```sh
node --test scripts/atlas-causal-reality.test.mjs
WARP_SOURCE_SHA=$(git rev-parse HEAD) node research/causal-reality-20261208/benchmark.mjs /tmp/causal-replay.json
npm test
npm run typecheck
env -u DATABASE_URL -u DIRECT_URL -u VERCEL -u VERCEL_ENV npm run build
# Start loopback preview of this exact build, then:
ATLAS_BROWSER_CHANNEL=chrome node scripts/atlas-futures-e2e.mjs http://127.0.0.1:19290/atlas
```

This is an actual browser-path integration, not yet deployed. Full field-level causal graph, GPU acceleration, direct GENOME/MicroFusion/SAMPO/World Engine upstream integration, persistent distributed verification, million-case independent corpus, Linux/UpCloud and phone tests remain open. No frontier-parity assertion. Next: source-owned dependency metadata for resident actor/global systems with exact full-state differential fallback; benchmark against this complete-state equivalence implementation and measure memory and real user workloads.

Final combined joint browser acceptance also passed on actual M5 Pro ANGLE Metal WebGL: flight digest 36f3596972efa2d6, 207 resident flight ticks, three linked ground calls, verified arrival after reload, duplicate dispatch disabled, no page/console errors, quality switch/resize and competing writer rejection. Raw combined-joint.txt.
