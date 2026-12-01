# Warpfield

A warp-speed starfield you steer with the pointer. Hold to boost. Ask Grok for a sector and the ship noses that way until you take the stick back.

The flight writes a chart: the path you flew, the sectors you were actually cleared into, and one spoken log from that trace. It stays in the browser.

Agents fly the same ship. Protocol `warpfield.agent.v1` is in [AGENT.md](AGENT.md) and `/agent.json`. On the flight page, `window.warpfield.execute({ op })`.

Speed, density, and mute are saved too.

## Deterministic authority candidate

The source-pinned Rust candidate in [`crates/warp-core`](crates/warp-core) adds a fixed-tick three-dimensional authority, atomic commands, idempotent receipts, canonical checkpoints, rollback and replay. It reuses the existing `SalesSquad/game-engine` world authority rather than creating another general world engine.

The browser renderer does **not** consume this authority yet. The exact implemented and unintegrated boundaries, source pins and verification results are recorded in [`crates/warp-core/VERIFICATION.json`](crates/warp-core/VERIFICATION.json).
