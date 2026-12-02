# Living Atlas expeditions — product qualification, 2026-12-02

## Verified scope
The /atlas route in Warpfield renders the actual original OMNIGENESIS world, not a substitute landscape. Source: SalesSquad/savi@e12ff486cab0595f716d4b92d70b7959c70fb954. Compiler seed 20261201, coarse=3. Original renderer and grid decoding are reused under vendor/omnigenesis with explicit source pins. Exact hash-pinned browser assets, no external model provider. World package publication: a51f14ea25c71a0f37e1417ce3223f5f279121de. Qualified product source: 9335be1221a4b61728d28a9a3fede60e6edb7765.

- 693 original instances; 38 authored destinations; actual coarse3 geometry, static AABB proxy clearance, observation altitude 39 m.
- 38/38 separate WASM destinations passed, 3256 flight ticks. Three-visit itinerary barn / berries-1 / berries-2: 415 accepted ticks, 5203 candidate ticks, start c2849eb362970dab and exact native/WASM end 36f3596972efa2d6.
- Source-pinned original og-sim compiled independently from the SAVI commit using Rust 1.98.1, wasm32-unknown-unknown, --release --offline --locked -p og-sim --lib, CARGO_INCREMENTAL=0, CARGO_PROFILE_RELEASE_LTO=false, CARGO_PROFILE_RELEASE_DEBUG=0. Binary 389407 bytes SHA256 75548b81ff79fbefe17a899cb29ea0bb1e6efd6728ae45d8e3c44b4905d2e53e. 18 agents all moved in 900 simulation ticks; independent WASM instances matched f59ee4e973487587; save/restore exact. A real call command was accepted (not proof of arrival).
- Preview, explicit approval, exact accepted trace, interruption, stale plan rejection, and bounded replay journal. Reload replays the accepted flight and checks the stored final digest. Local journal is not account-authenticated or server-persistent.
- Actual production-build Chromium desktop and 390x844 mobile E2E passed, resident runtime required. 693 instances, zero library meshes drawn, 348626 triangles at measured low setting. Restored flight digest 36f3596972efa2d6, zero external model requests, browser errors or shader errors. Screenshot is captured from the actual browser.
- Typecheck, lint (0 errors, 5 inherited warnings), 197 script tests + 87 TS tests = 284/284, production build passed. Existing database migration skipped because DATABASE_URL was unset. No production deployment. Earlier static browser test timed out; low software-renderer quality and bounded 1x/4x playback enabled successful resident-runtime test. Software renderer is SwiftShader, not Apple GPU or physical iOS qualification.

## Reproduction
Use exact product commit above. npm ci, npm run typecheck, npm run lint, npm test, npm run build. Start the existing built preview on a local port, then run ATLAS_REQUIRE_RESIDENTS=1 node scripts/atlas-product-e2e.mjs http://127.0.0.1:PORT/atlas. See script for screenshot environment override. Reuse existing authorized test hosts. Read evidence/wasm-mission.json, evidence/resident-wasm.json, evidence/browser-living.json.

## Boundaries and recovery
The 44,750,960-byte high-detail source GLB has SHA256 65671c10ba7bda41b6e7e01c3c187169ba1b7d3a2f5ace19a7e0c8242d2572d5. Full asset push returned HTTP 408; runtime geometry and all qualification metadata were published separately. The high-detail original remains in the Air producer worktree and its preserved local commit 11a2a2185d53ae05ca14205ed899b5e6aed39373, branch archive/atlas-full-package-local. Rebuild from source if unavailable. No claim of full remote high-detail artifact availability.

Ordinary MBP git clone failed DNS; actual complete tree materialization from the authenticated GitHub API validated all 338 Git blob IDs (63 retrieved through API; others from committed local Git objects), 23539001 bytes. No edits to the preexisting dirty worktree. No credentials copied or new compute purchased.

Static aerial survey only: joint dynamic collision authority, landing, adaptive Atlas V2 replan, newer floating-islands/observatory source, Chibi connection, learning from Atlas experiences, physical Apple GPU/mobile tests and production deployment are not yet qualified. Original resident simulation state and flight authority remain separate; no joint deterministic persistence claim.
