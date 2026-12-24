# Warpfield

A warp-speed starfield you steer with the pointer. A Rust core compiled to WASM owns the ship's motion, a small neural model trained here answers navigation requests in the browser, and other agents can fly the ship through a receipt protocol. Atlas adds destination planning on top of the same authority.

It started as a Grok App Builder workspace: React 19, TanStack Start, Vite and Nitro, built for Vercel. `package.json` still calls it `app-builder-workspace`.

## Check

From the repository root, with Node 26, Rust 1.100.1 and Python 3.12:

```sh
npm ci
npm test
npm run typecheck
npm run build:dev   # Vite and Nitro build, no database step
cargo test --locked --workspace --all-features --release
python3 -m venv /tmp/warpfield-venv && /tmp/warpfield-venv/bin/pip install -r neural/requirements.txt
for d in neural neural/atlas/scripts neural/v3 research/living-atlas-overlay-20261202/scripts; do /tmp/warpfield-venv/bin/python -B -m unittest discover -s "$d" -p 'test_*.py' || exit 1; done
```

Some GPU tests skip on a host without one. Not covered: browser end-to-end scripts (`scripts/*-e2e.mjs`), Core ML export and verification (Mac) and model training.

The portfolio check (`.dot/check.json`) runs these commands and takes a few minutes.

## Where things are

- `crates/warp-core`: fixed-tick flight authority. `warp-wasm`: browser interface and survey schedules. `warp-atlas`: scenario evaluation.
- `src/lib/authority/warp_core.wasm`: built from `warp-wasm` by `sh scripts/build-warp-wasm.sh`; rebuild it after changing the Rust.
- `src/agent/`: the agent protocol; `AGENT.md` and `public/agent.json` publish it.
- `src/lib/atlas/`: Atlas planning; the `*pin.ts` files there record hashes of binaries. `neural/`: model source, weights and evidence.
- `vendor/`: copies from other repositories, pinned. `research/` and dated files in `docs/`: experiment records.

## What breaks easily

- `vendor/game-engine` is checked byte for byte by `node scripts/verify-game-engine-pin.mjs`; moving the pin needs the replay qualification in `docs/adr/`, not a new hash.
- Callers depend on `warpfield.agent.v2` and the older v1: keep request replay and budget behaviour.
- The pointer or keyboard always takes control from an agent.
- `neural/atlas/scripts/apply_overlay.py` installed code that is now in `crates/`; it refuses to run on this tree and only its dry-run logic is still tested.

## How a change goes out

`npm run build` builds for Vercel and then runs `npm run db:migrate` against `DATABASE_URL` when one is set, so use `npm run build:dev` to try a build. `vercel.json` installs with `npm install --omit=dev`, so a package that the build needs belongs in `dependencies`.

## Rules from the App Builder template

The builder's skills and reference files are mostly not in Git, and working here does not need them. These rules still hold.

1. `npm run dev` serves on `0.0.0.0:8080`; the builder's preview and `startup.sh` expect that port. Start Vite through the npm scripts, which load `.grok/app-env.json` (it turns sign-in off locally).
2. `public/__grok/`, `server/` and `scripts/grok-pwa-*` are the platform's install page and page-head injector, which adds the "Created with Grok" pill. Hiding the pill is a Grok project setting, not a code change.
3. Keep `<PreviewHostBridge />` in `src/routes/__root.tsx`; the builder drives its preview through it and it does nothing elsewhere.
4. The share title and card come from `src/lib/og/site.json` and `public/og.jpg`. Do not add `og:*` tags to `__root.tsx`; the injector overwrites them.
5. Sign-in and the database are wired in `src/lib` but the product uses neither. If you add accounts, put `authMiddleware` on every server function and scope every query by `context.userId`.
6. **Brand-asset pass.** A subagent that regenerates the share card is never waited for: **no `wait_tasks`, never `get_task_output`** on it. It keeps `/workspace/.grok/og-pending` fresh (stale after 10 minutes). Details: [.grok/skills/og/SKILL.md](.grok/skills/og/SKILL.md).

<!-- agent-layout:entry:v1 -->
Read the [project agent guide](docs/agent/README.md) for ownership, implementation paths, checks and research handoff.
<!-- agent-layout:entry:end sha256=60ce9be3bafb1a943322cf7408e80073d1a46ad240d13fa86437f6a760d408c3 -->
