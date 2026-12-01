# Warpfield deterministic core

Source baseline: 22735966709b69dad0df99b3d60c0ad3c82a9103.
Dependency-free integer 3D fixed-tick state, bounded acceleration and velocity,
optimistic tick checks, atomic rejection, transition receipts and replay.

This is an isolated candidate, not yet connected to the existing Three.js renderer.
Run `cargo test --manifest-path crates/warp-core/Cargo.toml` with the approved toolchain.
Tests are authored, not executed. No claim of physical realism or cross-project integration.
Next: qualify existing World Engine/Witness contracts before adding adapters; define units,
tick frequency, orientation, persistence, authority and WASM ABI. Preserve the current UI.
