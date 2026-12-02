# Warpfield × Living Atlas — source overlay

## Delivery state

This package is a working native geometry-import / route-planning component and an **unqualified source overlay** for the existing Warpfield V6 authority. It is not a new physics engine or a replacement for OMNIGENESIS. It does not contain Living Atlas assets. The two-box GLB in `fixtures/` is deliberately synthetic and is used only for reproducible qualification. No production repository, remote host, Knowledge OS record or deployment was changed in this turn.

Known source continuation points, from the existing conversation and recovered history:

- Warpfield: `SalesSquad/warpfield`, PR #1, last verified revision `9603bfdf39af6c98be6e81f705afb5a6cc9b9e09`. Its Rust `predict_pose`, `input_command`, `goal_control`, `Flight::restore`, `Flight::apply`, and exact snapshot/digest mechanisms are the integration target. This revision was not re-fetched in this turn due to connector rate limiting.
- OMNIGENESIS: `SalesSquad/savi`, `claude/omnigenesis-20261130`, previously reported checkpoint `e12ff486cab0595f716d4b92d70b7959c70fb954`. Source discovery entry: `omnigenesis/docs/CURRENT_STATE.md`. The latest Living Atlas geometry, authored POIs, collision policy, asset path, and runtime schema were not retrieved. Do not treat this historical checkpoint as latest or promote the synthetic fixture as Atlas.

## What runs now

- `scripts/import_living_atlas.py`: reads embedded GLB 2.0 POSITION bytes, composes static node transforms with rational arithmetic, classifies every active mesh node from an explicit owner mapping, constructs conservative AABBs and source-bound named destinations. Emits compact WFA1 and JSON provenance. It does not fetch remote resources, invent POIs or silently ignore missing colliders. Static FLOAT VEC3 positions only; reject unsupported compressed, skinned, morphing and animated colliders rather than pretending they are qualified.
- `crates/warp-atlas`: dependency-free Rust 1.98.1 parser, bounded BVH, exact rational swept-segment/AABB intersection, authored-link or bounded visibility A*, and every-tick trace verifier. Cost is sum of ceiling-integer Euclidean edge lengths, optimal over the declared graph only. Collision tests concern declared conservative proxies; ignored or moving geometry and renderer effects are outside the certificate.
- `integration/atlas_binding.rs`: uses the actual known V6 APIs to compile a geometric route into up to 13 existing control strategies per waypoint, speculate with the same numerical transition, check each segment and re-execute chosen commands through a cloned full `Flight`. A separate replay verifies source snapshot/end digest and route traversal. It is a bounded greedy waypoint compiler, not a proof of globally time-optimal flight or guaranteed feasibility. This file is formatted but **not built against the owning repo** here. No live motion or UI activation.
- `scripts/apply_overlay.py`: guarded clean-checkout installation, dry-run by default, exact source HEAD required. Adds the crate/member/dependency/module; does not commit or push, and does not compile on the user's behalf. This is a handoff tool, not a new infrastructure service.

## Reproduce the actual local qualification

Use the already verified Nexus Rust 1.98.1 (catalog SHA-256 `5d09f6475dcc32c3d37d5dd999684d72d00ecfbc1124071ff8eedd38416ac5a5`). The staged Rust archive was checked against its exact 138,131,785-byte size and SHA-256 `ea71de712b31d5bf92f9e289a1b4da3726c30c5ab72b7bcfa1fd79d34e15f62e`; internal component sums passed before install. No host Node, Rust, CUDA or unpinned download used. Python importer needs NumPy, already present in the test runtime.

```sh
export PATH="$TOOLCHAIN_ROOT/rust-1.98.1/bin:$PATH"
python scripts/make_fixture.py
python scripts/import_living_atlas.py --glb fixtures/synthetic-obstacle.glb --mapping fixtures/synthetic-mapping.json --out fixtures/compiled
python -m unittest discover -s scripts -p 'test_*.py' -v
cargo test --release --offline --locked --workspace -- --nocapture --test-threads=1
cargo clippy --offline --locked --workspace --all-targets -- -D warnings
cargo run --release --offline --locked --bin atlas-route -- plan fixtures/compiled/world.wfa -8192 0 0 goal 256
```

The fixture's direct edge intersects the wall. The compiled route visits `entry` then `exit` before `goal`. This validates actual GLB ingestion and geometry, not Living Atlas content or flight dynamics. See `evidence/verification.json` and the complete test logs.

## Bind the real Atlas rather than replacing it

1. Recover exact current `savi` and Warpfield SHAs via Nexus/GitHub, then the actual existing canonical GLB and POI/collision metadata. Reuse an existing canonical collision proxy or semantic graph if present; do not generate conflicting ownership. Select the same scene/axis/scale transform as the renderer. The GLB raw SHA-256 and exact source revision must be established by the owning source/artifact receipt.
2. Inventory the selected real asset, e.g. `python scripts/inspect_living_atlas.py --glb ACTUAL.glb --sha256 ACTUAL_SHA --scene ACTUAL_INDEX`. Convert existing authored metadata into the explicit mapping contract shown by `fixtures/synthetic-mapping.json`; its zero commit and example IDs are fixture-only. `axis_map` is a signed axis permutation; `units_per_meter` is a positive rational; position units are 1024 per world unit. All mesh nodes must be in `collidable_nodes` or have an explicit `ignored_nodes` rationale. Each destination is bound to an original node+local offset or an explicitly authored world-space position. No dynamic-collider qualification is supplied here. If the canonical geometry has different encoding, extend the importer from actual source rather than weakening checks.
3. Run import, then `python scripts/verify_pack.py --glb ACTUAL.glb --mapping ACTUAL_MAPPING.json --pack OUTPUT/world.wfa --expected-pack-sha256 TRUSTED_PACK_SHA`. This independently rebuilds the exact bytes; the internal header alone is not cryptographic authentication.
4. Review the current Warpfield V6 API and run `python scripts/apply_overlay.py --repo /path/to/warpfield --expected-head VERIFIED_HEAD` for a dry run. On the exact reviewed clean worktree, add `--apply` to install the overlay. Update the existing Cargo lockfile offline using its pinned toolchain and inspect the diff. Compile `warp-wasm` against its **real** existing dependencies; run Rust unit tests, native/WASM parity, and qualified browser tests. The portable Rust archive in this session contains only the host standard library, not the wasm32 SDK; no host compiler substitution was made.
5. Wire the actual world renderer and selected destination through the existing `PlanSheet` / `MissionController` preview-and-confirm flow. Keep the actual `Flight` as sole authority. Use a route compiler receipt bound to exact asset pack, snapshot digest and command sequence. The V6 current one/two-leg preview API must be extended to accept the compiled multi-waypoint program; do not approximate curved flight safety using the current 20-tick sampled preview points. Invalidate preview if source or live start digest changes. Qualify collision-safe actual accepted commands and interrupted/released outcomes before committing.
6. Add true Living Atlas holdouts: station/island routes, blocked/unreachable links, transformed instances, navigation around terrain, interrupted flight, invalid source version and moving entities. Use canonical world geometry, independent renderer/coordinate parity, source-pinned receipts and actual browser execution. Promote only after these tests, and publish source-bound evidence through existing GitHub/Knowledge OS routes.

## Limitations

This delivers a portable, tested implementation increment. It does not claim Living Atlas rendered in Warpfield, actual collision-free flight in that world, completed agent integration, native Apple or GPU performance, or product deployment. The real source access blocker remains. The native benchmark uses 4,096 synthetic static boxes and 12,000 short segment queries; do not extrapolate the speedup to full scenes, dynamic obstacles or browser rendering.
