# Adaptive Runtime V3 — integrated closure receipt (2026-12-08)

Tested executable source commit: `7e9e587bc5c472db34e66b4a2653ef96151ecb35`; tree `ad050d52baf52ed98410e11fe0d7f2e52e48e36f`. Base main `9a208b13014faec77372142377dca3e4fcd51b48`, exact original PR #7 head `5c1caea58e93db860a6b3372900327b866f16260`, original PR #8 head `f52f02da4363a00f155c865d4f9c874d479f0091`. The two heads were integrated without conflict in an isolated checkout. The subsequent receipt commit adds documentation only.

- macOS arm64, Apple M5 Pro, Node 26.13.0; lockfile `npm ci` installed 430 packages, including both previously missing dependencies. No existing workspace modified.
- Full `npm test`: scripts 203/203 + TypeScript 103/103 = 306/306, no failed or skipped tests.
- `npm run typecheck`, changed-file ESLint and Prettier, `git diff --check`: passed. The pinned vendor JS is intentionally only minimally adapted, not reformatted.
- `npm run build` completed production Vite/Nitro Vercel artifact; DATABASE_URL and DIRECT_URL unset, database migration skipped, no live deployment.
- Native Chrome 158.0.8127.108 with Playwright 1.64.0, sandbox requested, no no-sandbox or forced software flags in the native run. Actual scene WebGL2 renderer reported ANGLE Metal Apple M5 Pro. Local production preview only, loopback; server stopped after test.
- Browser report: quality-tier changes, viewport resize, exact flight digest 36f3596972efa2d6, 207 resident ticks, three unique linked ground commands, verified arrival after reload, duplicate dispatch disabled, zero page and console errors.
- Single-command mutating rejection reproduced against original WASM (hash changed with empty journal); fixed by one checkpoint per operation, with independent exact retry parity and fail-closed rejection after restore failure. The original grouped rollback is preserved.
- Actual browser reproduced the upstream Post lifecycle error `t.dispose is not a function`: width and height had been included in the target disposal loop. Independent lifecycle test failed before and passed after the explicit-target fix. Original source blob 436abc2f7a5afac5526df558f89d8c18e4f90f75 retained in vendor pin, adapted blob 62a6a45e917a57f71fc518f98b40c45d38cd8f37. No shader/physics/model changes.

## Reproduction

```sh
npm ci --no-audit --no-fund
npm test
npm run typecheck
env -u DATABASE_URL -u DIRECT_URL npm run build
# Start the build preview on loopback; stop it after the browser check.
npm run preview -- --host 127.0.0.1 --port 19281 --strictPort
ATLAS_NATIVE_GPU=1 ATLAS_BROWSER_CHANNEL=chrome node scripts/atlas-joint-e2e.mjs http://127.0.0.1:19281/atlas
```

## Receipt SHA-256

| Evidence                           | SHA-256                                                          |
| ---------------------------------- | ---------------------------------------------------------------- |
| Single-command red log             | 4272c47cb0d6f5dafcf60be615704070321e4a01a07f18479d48c10bf2f181e5 |
| Combined focused green log (23/23) | 2262de4b406904ea4e8c75dfb6a21136f3f5b3f518df75f59c36fcef3395159c |
| Post lifecycle red log             | 83673c283aae6ddc434fdf5b8171bb74ac87b3b937fbb862c58fba1c56e4eacc |
| Post lifecycle green log           | edff8b619e833236bcdfa43895166f57fafc67503c591d14cfa8b83d9712b9e4 |
| Full test log                      | d0e42cc804276f3899555754b182be0ab5411aa2e092af61e2f56b2833bb9a38 |
| Typecheck log                      | 8fa1cf5506304e8abac55868e7f1a136c9b1dde57a3981a382da4c21ea129a6f |
| Lint log (empty)                   | e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 |
| Format log                         | 17aa973d3f004560237d9a95171210b0671deff23d61628eecf7322ff5938f20 |
| Production build log               | c1285b82be85ab6bbd87153b94dd37d5e2eb8e9838353e2f73ebc1d50a13bd45 |
| Joint browser log                  | 71edbf5481952e98a1a087b1b83a8e7f57e40a3629b0cea73e6835f9acd6dd51 |
| Joint screenshot                   | c50b72f75a6660785afd55a650f877eab199c735a24d8600ab11a488ed26999d |

The browser JSON is stored alongside this receipt. Raw logs and screenshots remained in the isolated test directory at receipt creation; their hashes are evidence references, not a claim of artifact-bridge persistence.

## Boundaries

Current Chat sandbox could not resolve github.com, and no admitted direct UpCloud execution tool was exposed. Exact source was fetched through GitHub and tested in a temporary MacBook Pro checkout for desktop device validation and isolated production compilation. No external deployment, live migrations, physical phone/Safari validation, independent final Linux build, GPU frame-time speedup, regional physics, GENOME/MicroFusion integration, durable incremental checkpoints or autonomous model training is claimed. Desktop browser acceptance is separate from those release and V4 items.
