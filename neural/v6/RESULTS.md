# V6 execution evidence

The exact transition is shared with the existing source-pinned Warpfield Rust
authority. Pure speculative state steps omit ECS/receipt allocation; full cloned
ECS branches verify chosen previews and live execution checks the expected end
digest. Fixed-family goal search prunes non-improving rollouts, retains incumbents,
and exposes a conservative distance/speed lower bound. On 1024 new integer target
scenarios (seed 20261251), exact search matched the unpruned full ECS reference
1024/1024, with mean planning latency 0.7325 vs 9.7171 ms (13.27x), p95 1.528 vs
17.164 ms, 1695.83 vs 3474.02 speculative ticks. Replanning K=10 averaged 120.046
flight ticks vs static 137.278, with 1.204 ms p95 per replan; cumulative planning
6.113 ms. These are Node/WASM timings on one MBP, not total product speed or
slowest-device evidence. 128 axis-aligned starts at rest have an analytic exact
tick bound and feasible integer speed profile; arbitrary 3D global optimum is
not established. The UI confirms a single fixed-family plan, not an online
receding-horizon route.

The learned 32768 x 32 subword table and 21-way classifier were trained on the
existing UpCloud CPU worker, with the original locally cached frozen E5 teacher
during training only. Two matched 1500-step arms, 15102 synthetic surfaces,
5930 eligible additions each. Random and active arms have equal 1049360-byte
int8 artifacts. Random selected from validation (57.91% exact nav, 20.18% mission
vs active 57.91% / 17.49%); active acquisition did not demonstrate general benefit.
Common dev random 73.01% nav / 55.56% mission; active 74.23% / 55.56%.
New 1000 compositions random 76.05% / 54.97%; active 76.69% / 54.30%; neither
beats V5.1's 60.93% mission. One wrong clearance in nine authored challenge
abstentions persists. No automatic language execution promotion. Python/JS
typed action parity on both 256-row fixtures; shared V5 composer parity retained.
Isolated actual WASM execution: 97/157 executable intended outcomes for random
vs 96/157 V5.1, p95 parsing + exact preview 1.831 vs 5.571 ms on MBP. All 157
executed plans match their own preview digest; 60 are incorrect relative to
the annotated target. Confirmation is mandatory for every new UI preview, not
evidence that a person confirmed correctly. Old v2 product and agent routes
remain unchanged. Real human acceptance data (600 executable/300 abstentions,
four languages, disjoint authors and independent calibration) remains missing;
the sealed evaluator refuses synthetic data and fails closed on calibration.

The Plan panel uses the trained binary, shows an exact projected route and typed
legs, pauses live authority while reviewing, and accepts only a current ticket
by explicit confirmation. Manual control, disposal, overlay and hidden-page
interruptions cannot claim completion. Goal mode uses exact bounded search.
See verification.json for actual application/browser qualification. No production
deployment or claim of 10x quality improvement; no new paid resources or
external inference dependency. Reuse earlier ANE Lab and Nexus results, do not
force ANE for a workload where CPU is faster.
