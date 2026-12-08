# Intelligence Compiler OS V1 — bounded Warpfield research

## Executed sources and authority boundary

Exact qualified source: a1cae0197d106690ccb3214c4d6a55bbfca20452. Original Warpfield parent eac20fb9e3f2af923a52c2cad2425523a8bbd29e. Native Rust 1.98.1 on Apple M5 Pro, offline locked Cargo workspace. Existing warp-core reuses the vendored Game Engine World Core at source 5dea74b00e151d74eb8f5232ced2cda1ecee2478 (vendor/game-engine/SOURCE-PIN.json). Actual public/living-atlas/world.wfa SHA256 834260f60c64f767351e216724add20e2fdcb827b7ff07e2b0e398a7250411db, 38 destinations, 695 conservative static proxies from SAVI e12ff486cab0595f716d4b92d70b7959c70fb954. This is native evaluation of source-owned game assets, not a physical aircraft or a live dynamic resident-world simulation. Existing serving weights, product WASM, browser routes, authority and deployment unchanged.

SAMPO's exact paired-route calibration at SalesSquad/sampo@1310092ced2ca17ec845d2da5885ff46aefa9f9b, src/engine_v2/proof_cost_v14.rs, informed separation of selection from exact replay. Its actual API binds retrieval indexes and queries; no SAMPO library code linked or executed. No separate current World Engine repository integration, GPU work, Conductor lease, UpCloud execution, independent Linux/device qualification or production release.

## Implementation

- Existing semantic-proof module validates a bounded command's four-axis witness. It is not proof of natural language truth and never grants execution. Explicit caller-supplied typed intent and policy must match before the sandbox execution function can run.
- 27 candidate programs, eight ticks. Research mapping only: first two axes select world-space X/Y displacement of -256, 0, or +256 fixed units; Z unchanged; mood/style are annotations, no yaw, pitch or boost. Three acceleration gains per axis and three schedules. Not a real product control mapping or general route planner. Terminal position error and velocity bounded; lexicographic cost is squared terminal error, L1 acceleration effort proxy, deterministic candidate ID. Effort is not energy consumption.
- Fast predict_pose and Atlas BVH forecast; cache identical acceleration schedules in the same initial state/immutable atlas/policy. Candidate IDs regenerated; cost ID restored. No cross-state reuse. Independent full ECS Flight.apply replay for every candidate with linear static-proxy checks (shared underlying exact rational intersection and physics kernel), compare all outcomes, selected commands/poses, exact serialized Replay bytes and digest. Negative decision audit checks initial blockage separately and fully enumerates alternatives on NoFeasible. All operations on isolated restored worlds; original state unchanged. Certificate is structural, not a signed authorization or cryptographic proof.
- Bounded HintTrainer observes only verified complete certificates, rejects duplicate snapshot/intent/policy and caps at 4096. Immutable Atlas instance and exact initial velocity, two motion axes and policy bind context. Minimum four samples; freeze picks candidate feasible in every training observation and lowest aggregate error/effort/ID. Hint affects exploration order only; all candidates still evaluated, complete final certificate unchanged. Unknown context falls back. No persistence, cross-world transfer, model training, pruning, or learning authority. High hint hit rate reflects small deterministic candidate set and stationary zero-velocity starts.

## Actual qualification

52/52 Rust workspace tests, zero skips or failures, 11 focused tests including 3 original semantic tests and 8 new contracts. Final log SHA256 f61b136b79ed02de943e16fa1f298c74946a8d69c46f92c879cd4b35afb7735f.

1. Destination campaign: first 24 actual Atlas destinations, four altitude offsets and nine directions, 864 cases. 864 verified private sandbox executions, 6,912 selected ticks. 23,328 candidate outcomes independently replayed; 17,184 feasible, 6,144 terminal refusals, zero collision in this cohort. 13,920 distinct forecast computations, 9,408 exact schedule reuses (40.33% fewer forecast evaluations; independent replay unchanged, not end-to-end speedup). 768 improvements vs the explicitly weak candidate-zero nominal baseline (not the current production planner). Initial pre-cache campaign 540.496 ms, final 552.463 ms on non-isolated host; no timing improvement claimed. Raw final campaign JSON.
2. Obstacle campaign: sample every seventh declared proxy up to 100, both directions from face-adjacent and top-face positions. 1,800 cases, 1,788 initially blocked, 4 clear starts with no feasible candidate, 8 verified sandbox executions, 324 independently checked candidate outcomes: 150 feasible, 126 colliding, 48 terminal. Two accepted cases included rejected colliding alternatives. The high initial-blockage share is intentional and reflects overlapping conservative proxies; this is not a representative flight workload. Negative decisions independently verified. Earlier 1,000-case horizontal-only run retained separately.
3. Learning campaign: 216 verified training plans (first 24 destinations at one altitude), nine frozen motion contexts. 504 heldout cases across other 14 destinations and four altitude offsets; fixed stationary starting velocities, same mapping and policy, different annotations. Candidate zero optimal 56/504, learned first choice optimal 504/504. All 504 complete final decisions and certificates exactly identical to ordinary order; no refusals or missing contexts. Heldout destinations are disjoint, but underlying deterministic motion and geometry asset are shared. No speedup from ordering alone, no independent generalization/safety claim. Raw JSON.

## Reproduction

From exact tested source at repository root:
```sh
export CARGO_TARGET_DIR=/tmp/warp-intelligence-replay
export CARGO_PROFILE_RELEASE_LTO=false
cargo +1.98.1 test --offline --locked --workspace
cargo +1.98.1 run --offline --locked --release -p warp-intelligence-research --bin warp-intelligence-research
cargo +1.98.1 run --offline --locked --release -p warp-intelligence-research --bin obstacles
cargo +1.98.1 run --offline --locked --release -p warp-intelligence-research --bin learn
```

Source revision, Atlas pack, test output and raw counts are pinned; elapsed time is environment dependent. No external provider calls. Do not equate this isolated static-proxy research loop with production control, unrestricted command parsing, dynamic collision freedom, global route optimality, or actual SAMPO/World Engine upstream integration. Next: use source-owner approved typed action IR with actual resident-world dynamic effects and real mission goals, require independent replay on source-owned Linux, then explicit product/authority approval before any activation.
