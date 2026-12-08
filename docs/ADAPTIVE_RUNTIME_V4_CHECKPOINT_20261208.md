# Adaptive Runtime V4 — incremental checkpoint qualification

Tested executable commit: 480d4d309f223d0f988ab8366d64eec1c9f0e23f; tree a980de3a9804f1206540b854794dd7a9f8ed6ad7. Base: 4aa0cb288d717357e500243ac4c0acb75dc00bfe.

Browser-local journal v2 retains immutable flight receipts and resident events in separate parts, publishes a single root manifest after all new parts are written, and reuses accepted prefixes. The existing v1 JSON import/export and independent WASM replay remain the authoritative validation contract. Legacy localStorage is read before migration. No fast unverified snapshot restore, remote durability, authentication, or cross-device sync is claimed. Web Locks admits one writer per origin/key; if unavailable or busy, the session cannot persist or discard. Interrupted saves remove only their own new parts; a process crash can leave unreachable parts, which may consume quota. No automatic deletion of other sessions' records.

- MacBook Pro / Node 26.13.0 / Chrome 158, Apple M5 Pro ANGLE Metal WebGL2; no forced software flags, sandbox requested.
- Full npm suite 203 script + 107 TypeScript = 310/310, no fail/skip. Typecheck, targeted lint and format, production build with live database variables unset passed.
- Four new checkpoint tests include five injected failures (four parts and manifest), migration, unchanged-state skip, append-only enforcement, stale writer, missing parts, exact retry and explicit discard.
- Actual production preview verified flight digest 36f3596972efa2d6, 207 resident ticks, three unique linked calls, reuse of three immutable flight/boundary parts, three new ground parts, competing Web Lock rejected, arrival after reload, zero page/console errors. Existing GPU renderer confirmed; no GPU timing claim.
- Synthetic storage-write fixture (12 receipts, 36 events, real UUID-sized references): full JSON 8386 characters versus manifest 2171 characters on idle tick advance (74.11% fewer value characters written); zero new parts, 48 reused. Identical repeat writes zero values. Not a physical disk-write or real-world latency measurement.

Evidence SHA-256:

- full test log: 3247567bd49d7f597df5e7bdb512dba55f7b5614c2f9e013dc781cfb5b79b6c9
- production build log: b3bc2c7dbf3a13933856115363681e5b8394ed35d80f5241098021ce6191363e
- joint browser log: fb0da4d2093f1dd108b55d93060c8fb5363da91194e8d2f9ed3b79dc73307dae
- joint screenshot: f0f67faaf696d80ff02f71db3491f863aadd1ef0ab84513ea92757ad9d58ffee

Reproduce: npm ci; npm test; npm run typecheck; env -u DATABASE_URL -u DIRECT_URL npm run build; start local preview; ATLAS_NATIVE_GPU=1 ATLAS_BROWSER_CHANNEL=chrome node scripts/atlas-joint-e2e.mjs http://127.0.0.1:PORT/atlas.

Sandbox GitHub DNS failed, so isolated Mac checkout used. No connected Vercel project found under the authenticated account/team by name or repository. Regional physics, GPU timing comparison, external backend integration, autonomous training and live deployment remain separate.
