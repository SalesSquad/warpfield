# ADR 0001: Reuse the game-engine authority in Warpfield

Status: implemented candidate on `warpfield/deterministic-core`  
Date: 1 December 2026

## Decision

Warpfield will not grow a second general-purpose world engine. Its deterministic
flight authority is an adapter over exact, source-pinned files from
`SalesSquad/game-engine`:

- `engine-world-core` owns canonical entities, atomic ticks, WCS1 snapshots,
  digests and bounded history.
- `engine-sim` remains included because it is an upstream dependency and its
  existing tests provide an additional deterministic baseline.
- `warp-core` owns only Warpfield's component schema and product contract:
  position, velocity, attitude, boost, command identity, receipts and WFR1 replay.

The pin and Git blob identities are in `vendor/game-engine/SOURCE-PIN.json`.
Vendoring is used so the private repository can build offline without hidden Git
credentials. Upstream ownership is retained; the copied source is not forked or
modified.

## Consequences

This removes the independent `State::step` implementation originally introduced
in PR #1. Warpfield now inherits the same authoritative snapshot, rollback and
atomicity semantics already tested in the portfolio. A renderer cannot silently
become authority: Three.js, future WebGPU and native Metal surfaces must consume
accepted receipts or restored checkpoints.

The source pin is deliberate. Updating it requires comparing the upstream blobs,
running all upstream and Warpfield tests, and recording a new verification receipt.
No claim is made that the current browser app already uses the Rust authority.
That adapter remains a separate integration gate.

## Rejected alternatives

1. Keep the new standalone Warpfield state machine. Rejected because it duplicated
   solved authority, replay and checkpoint work and would drift from Game Engine.
2. Depend on the private Git repository at build time. Rejected because offline and
   sandbox builds would require ambient credentials and network availability.
3. Mirror the Rust authority in TypeScript. Rejected because two writable state
   implementations would make divergence a product property rather than a test.
