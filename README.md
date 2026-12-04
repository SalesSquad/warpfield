# Warpfield

A warp-speed starfield you steer with the pointer. Hold to boost. Ask navigation for a sector and the ship noses that way until you take the stick back.

The flight writes a chart: the path you flew, sectors whose clearance motion actually completed, and one optional spoken log from that trace. It stays in the browser.

Agents fly the same ship through receipt protocol `warpfield.agent.v2`; v1 remains for compatibility. V2 adds request idempotency, rolling spend budgets and final autopilot outcomes. See [AGENT.md](AGENT.md) and `/agent.json`.

Speed, density, mute, and the optional **Calm** presentation are saved locally. Calm caps visual trails at 20 ms, disables camera roll, boost zoom, and shake, and softens shader boost. The current system reduced-motion preference always takes precedence, including changes while this view is open. Flight speed, control, and authority receipts are unchanged.

## Deterministic authority candidate

The source-pinned Rust candidate in [`crates/warp-core`](crates/warp-core) adds a fixed-tick three-dimensional authority, atomic commands, idempotent receipts, canonical checkpoints, rollback and replay. It reuses the existing `SalesSquad/game-engine` world authority rather than creating another general world engine.

The browser renderer consumes the compiled Rust/WASM authority at 60 Hz. The exact implemented and unintegrated boundaries, source pins and verification results are recorded in [`crates/warp-core/VERIFICATION.json`](crates/warp-core/VERIFICATION.json).

Run `node scripts/verify-game-engine-pin.mjs` to check the five vendored Git
blob identities offline. `scripts/check-rust-authority.sh` runs this check
before Cargo. The check verifies the vendored bytes recorded in the existing
pin; it does not fetch upstream or authorize advancing that pin.

The current five-file pin remains at `5dea74b00e151d74eb8f5232ced2cda1ecee2478`.
An authenticated comparison at Game Engine main
`5765e0a37e6b0d50eede6782ef785669f4c3dad9` found three files unchanged and
two changed (`crates/world-core/src/lib.rs` and
`crates/world-core/tests/contracts.rs`). A future update needs a fresh review
and full replay qualification under ADR 0001, not a hash-only update.

## Own local neural navigator

The flight director and log use the trained Warpfield Neural Engine instead of a remote model. See [training, weights, Core ML export and qualification](neural/README.md). Local speech is optional and no inference key is required.
