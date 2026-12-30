<!-- agent-layout:map:v1 -->
# Agent guide for SalesSquad/warpfield

## Purpose and ownership

This guide covers work in `SalesSquad/warpfield`.
A browser flight instrument with a bounded agent command surface.
Start with the project description in [`README.md`](../../README.md).
Confirm the responsible maintainer through the current project assignment or pull request.

## Source map

- Project contents — [`src`](../../src), [`server`](../../server), [`scripts`](../../scripts), [`migrations`](../../migrations), [`public`](../../public).
- Project documents — [`AGENT.md`](../../AGENT.md).
- Project definition — [`package.json`](../../package.json).

## Develop and verify

Read [`README.md`](../../README.md) before selecting a change.
The root [`package.json`](../../package.json) declares `npm run test`. Review its implementation and run the relevant check for the change.

## Research and handoff

Check prior issues, pull requests, source material and verified results before repeating work. Keep private inputs with their authorized owner. Record the source revision, result, evidence and remaining limits in the current task or pull request.
<!-- agent-layout:map:end sha256=a24db1de197e8a4bea5494225ad3dba87ec2aee59cf1ff68a660008cf1fae95a -->


## Project-specific routes

- [`src/routes/index.tsx`](../../src/routes/index.tsx): browser route.
- [`src/components/warp/Warpfield.tsx`](../../src/components/warp/Warpfield.tsx): flight interaction.
- [`src/agent/protocol.ts`](../../src/agent/protocol.ts): command parsing and validation.
- [`AGENT.md`](../../AGENT.md): published agent protocol.
- [`public/agent.json`](../../public/agent.json): machine-readable local interface.

**Verification and limits**

- Use the package lock and `npm run typecheck`.
- Exercise real browser steering, chart history, and manual takeover. Do not equate scaffold smoke with product acceptance.

Start with offline controls and existing local operations. Provider-dependent requests are separate from routine flight testing.

### Portable CI

The declared UpCloud check retains the locked root Rust and Node checks
and all four previously detected Python discovery groups. The copied
Conductor overlay helper is pinned by SHA-256 and supplies NumPy 1.26.4
only within an isolated Ubuntu Noble CPython 3.12 environment. The helper
is the same owner-reviewed implementation as the existing AJO60 and
forge-cvw declarations. Metal-only tests retain their existing environment
skips; this portable check does not qualify Apple MLX/Metal or native browser
semantics. The atlas compatibility installer points to the original
source-owned overlay payload retained under research, not a second copy of
the integrated runtime binding.
