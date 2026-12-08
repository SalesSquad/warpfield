# Symbolic optimality — exact rank elimination

Base e9ed3b6d8a4b3ce651479c7d762d59ee7dcb5c72. Benchmarked executable 4f83bb3277ca2d37275117292c91b5c79f37eae1; final formatted source and additional collision proof regression 7202150f89162ec9eba908f4a8b195949b53e8fc.

The existing 27-candidate, eight-tick compiler is extended with a separate exact optimality certificate. The specialized coefficient calculation and independently derived command-sum ranking are compared through the existing full ECS reference. A conservative envelope proves absence of velocity and position saturation; outside this domain the existing full compiler and verifier are retained. For a symbolic winner every superior terminal-feasible candidate must have a verified collision; inferior candidates and terminal-infeasible candidates are excluded algebraically. The winner's full trajectory, command IDs, replay bytes and digest remain exact. No live authority or generalized route optimality.

## Measured MacBook Pro campaign

Actual pinned Atlas, 38 destinations x 4 heights x 2 initial velocities x 9 motion intents = 2736 cases. Every case selected; all 2736 winner IDs and final digests match full compiler, and symbolic replay bytes match original. No refusal in this timing cohort. Full original verification: 73872 candidate trials; symbolic: 2736 (one each). Reduction 96.2963%. Independent negative/refusal audits remain full replay.

12 alternating paired release campaigns, each includes compile and verify (and refusal audit if applicable), excludes initial scenario generation. Baseline milliseconds:
[3309.641959,2770.672625,2163.31675,3630.917,3084.35575,2999.83675,3089.935958,2613.608417,2208.983833,2001.394875,2126.837583,2601.996708]
Symbolic milliseconds:
[199.330417,215.601417,211.199833,234.148042,206.902709,220.66125,202.742958,201.919042,133.767166,133.402833,194.641791,145.136542]
Median 2692.140521 vs 202.331 ms = 13.3056x. Minimum paired speedup 10.243x; minimum baseline / maximum candidate 8.548x. These are batch timings on a shared host, not per-request latency or browser performance. Raw bench log SHA256 bb117380ca389d933e9b7c3dce1d050e9f561d73857249f3c4723be70bfe76bc.

## Regression evidence

Final formatted source: 60/60 Rust workspace release tests, zero failures (including predictive-research feature), log SHA256 8e3c69cc4659b4d3419fd9102d1399fc13a58f4e0ed67e16ec88324c4234e53f. Four focused symbolic tests cover actual Atlas moving initial states, saturation fallback, obstacle/refusal cases, certificate tampering, changed geometry with the same declared identity, and a superior candidate collision that must be independently demonstrated. Mac mini independently passed the first three focused tests at benchmark source.

Reproduce: cargo +1.98.1 test --offline --locked --release --workspace --features warp-wasm/predictive-research; CARGO_PROFILE_RELEASE_LTO=false cargo +1.98.1 run --offline --locked --release -p warp-intelligence-research --bin symbolic.

No changed browser binary or deployment, external paid compute, direct SAMPO/GENOME library integration, dynamic resident+flight collision proof or million-case campaign. Rust research API is explicit opt-in.