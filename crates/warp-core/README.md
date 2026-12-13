# Warpfield deterministic authority

`warp-core` is the authoritative single-ship simulation boundary for Warpfield.
It adapts the existing, source-pinned `engine-world-core` implementation from
`SalesSquad/game-engine`; it does not introduce another general world engine.

## Contract

- 60 explicit logical ticks per second; elapsed wall time is never simulation input.
- Canonical integer position, velocity and attitude. No floating-point authority.
- One atomic command advances one tick or leaves all state untouched.
- `command_id` is idempotent inside the bounded session receipt window. Reusing an
  ID for different input fails closed.
- Canonical WCS1 checkpoints, FNV-1a divergence diagnostics, bounded rollback and
  WFR1 input replay with expected final digest.
- The current Three.js/WebGL scene remains presentation-only until a reviewed
  native/WASM adapter consumes these receipts.

The position and velocity axes are world-space fixed units. A full attitude turn
is 1,000,000 units. The integration layer is responsible for translating the
current pointer steering and renderer coordinates into this contract.

## Verification

Use the workspace-declared Rust 1.99.1 toolchain:

```sh
cargo fmt --all -- --check
cargo test --offline --workspace --all-targets
cargo clippy --offline --workspace --all-targets -- -D warnings
cargo run --offline --release -p warp-core --example measure
```

The source pin and exact vendored blob identities are recorded in
`vendor/game-engine/SOURCE-PIN.json`.
