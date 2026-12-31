//! Native, synthetic integer schedule ledger benchmark; no simulation,
//! commands or provider effects. No timing threshold or default change.
use std::io::Write;
use std::time::Instant;
use warp_wasm::survey_schedule::{Error, Schedule, ScheduleMemo, compile};

type Query = (u32, u32, u32);

fn encode(result: Result<Schedule, Error>, out: &mut Vec<u8>) {
    match result {
        Ok(plan) => {
            out.push(0);
            for v in [
                plan.horizon,
                plan.quantum,
                plan.dense_ticks,
                plan.actual_ticks,
                plan.reused_ticks,
                plan.shared_prefix_steps,
                plan.branches.len() as u32,
            ] {
                out.extend_from_slice(&v.to_le_bytes());
            }
            for b in plan.branches {
                for v in [b.delay, b.shared_steps, b.branch_steps] {
                    out.extend_from_slice(&v.to_le_bytes());
                }
            }
        }
        Err(e) => out.push(match e {
            Error::Shape => 1,
            Error::Budget => 2,
            Error::Accounting => 3,
        }),
    }
}

fn run(
    queries: &[Query],
    mut f: impl FnMut(u32, u32, u32) -> Result<Schedule, Error>,
) -> (Vec<u8>, u128) {
    let mut out = Vec::new();
    let t = Instant::now();
    for &(h, q, m) in queries {
        encode(f(h, q, m), &mut out);
    }
    (out, t.elapsed().as_nanos())
}

fn sample(label: &str, queries: &[Query], expected_hits: usize, expected_warm_hits: usize) -> [u128; 3] {
    let (baseline, baseline_ns) = run(queries, compile);
    let mut memo = ScheduleMemo::default();
    let (cold, cold_ns) = run(queries, |h, q, m| memo.compile(h, q, m));
    assert_eq!(cold, baseline);
    let cold_stats = memo.stats();
    assert_eq!(cold_stats.0, expected_hits);
    assert_eq!(cold_stats.0 + cold_stats.1, queries.len());
    assert_eq!(cold_stats.2, 32);
    let (warm, warm_ns) = run(queries, |h, q, m| memo.compile(h, q, m));
    assert_eq!(warm, baseline);
    let warm_stats = memo.stats();
    assert_eq!(warm_stats.0 + warm_stats.1, queries.len() * 2);
    assert_eq!(warm_stats.0 - cold_stats.0, expected_warm_hits);
    // Write directly to stdout so the test runner can retain exact timing
    // even without --nocapture. Timer results are observational, not gates.
    writeln!(
        std::io::stdout(),
        "SCHEDULE_MEMO_BENCH workload={label} requests={} bytes={} baseline_ns={baseline_ns} cold_ns={cold_ns} warm_ns={warm_ns} cold_hits={} warm_hits={} entries={}",
        queries.len(),
        baseline.len(),
        cold_stats.0,
        warm_stats.0 - cold_stats.0,
        warm_stats.2,
    )
    .unwrap();
    [baseline_ns, cold_ns, warm_ns]
}

fn row(label: &str, queries: &[Query], expected_hits: usize, expected_warm_hits: usize) {
    let mut baseline = [0; 3];
    let mut cold = [0; 3];
    let mut warm = [0; 3];
    for i in 0..3 {
        let measurement = sample(label, queries, expected_hits, expected_warm_hits);
        baseline[i] = measurement[0];
        cold[i] = measurement[1];
        warm[i] = measurement[2];
    }
    baseline.sort();
    cold.sort();
    warm.sort();
    writeln!(std::io::stdout(), "SCHEDULE_MEMO_MEDIAN workload={label} requests={} reps=3 baseline_ns={} cold_ns={} warm_ns={}", queries.len(), baseline[1], cold[1], warm[1]).unwrap();
}

#[test]
fn alternating_and_unique_workloads_preserve_every_byte() {
    // All adjacent requests differ, so the existing last-request ABI slot
    // cannot remove this repeated work. Each key is valid and explicit.
    let pool: Vec<_> = (1..=32u32).map(|m| (112, 7, m)).collect();
    let repeated: Vec<_> = (0..4096).map(|i| pool[(i * 13 + 5) % 32]).collect();
    row("alternating", &repeated, repeated.len() - 32, repeated.len());
    let unique: Vec<_> = (1..=64u32)
        .flat_map(|q| (1..=32u32).map(move |m| (16 * q, q, m)))
        .collect();
    row("unique", &unique, 0, 32);
}

#[test]
fn bounded_cache_admits_only_verified_exact_keys() {
    let mut m = ScheduleMemo::default();
    for input in [(112, 7, 3), (112, 7, 5), (112, 14, 3), (16, 1, 3)] {
        assert_eq!(m.compile(input.0, input.1, input.2), compile(input.0, input.1, input.2));
    }
    assert_eq!(m.stats(), (0, 4, 4));
    assert_eq!(m.compile(112, 7, 3), compile(112, 7, 3));
    assert_eq!(m.stats(), (1, 4, 4));
    for _ in 0..2 {
        assert_eq!(m.compile(0, 7, 3), Err(Error::Shape));
        assert_eq!(m.compile(16, 1, 511), Err(Error::Budget));
    }
    assert_eq!(m.stats(), (1, 8, 4));
    for mask in 1..=64 {
        assert_eq!(m.compile(16, 1, mask), compile(16, 1, mask));
    }
    assert_eq!(m.stats().2, 32);
    // The full validated request remains reusable after unrelated refusal.
    assert_eq!(m.compile(112, 7, 3), compile(112, 7, 3));
    assert_eq!(m.stats().2, 32);
}
