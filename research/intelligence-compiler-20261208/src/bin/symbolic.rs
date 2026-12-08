use std::time::Instant;
use warp_atlas::Atlas;
use warp_core::{Flight, InitialState};
use warp_intelligence_research::symbolic::*;
use warp_intelligence_research::*;
fn main() {
    let a = Atlas::from_bytes(include_bytes!("../../../../public/living-atlas/world.wfa")).unwrap();
    let p = Policy {
        clearance: 32,
        max_error: 128,
        max_terminal_speed: 16,
    };
    let mut cases = Vec::new();
    for d in a.destinations() {
        for h in [0, 512, 2048, 8192] {
            for v in [[0; 3], [3, -5, 2]] {
                for x in 0..3 {
                    for y in 0..3 {
                        let mut pos = d.position;
                        pos[1] += h;
                        cases.push((
                            Flight::with_state(InitialState {
                                position: pos,
                                velocity: v,
                                ..Default::default()
                            })
                            .unwrap(),
                            Intent([x, y, 0, 0]),
                        ));
                    }
                }
            }
        }
    }
    let mut selected = 0;
    let mut symbol = 0;
    let mut checked = 0;
    let mut refused = 0;
    for (f, i) in &cases {
        match (compile(f, &a, *i, p), compile_optimal(f, &a, *i, p)) {
            (Ok(c), Ok(n)) => {
                verify(f, &a, &c).unwrap();
                verify_optimal(f, &a, *i, p, &n).unwrap();
                assert_eq!(c.winner, n.winner());
                assert_eq!(c.final_digest, n.digest());
                selected += 1;
                if let Decision::Symbolic(s) = n {
                    symbol += 1;
                    checked += 1 + s.collisions.len();
                    assert_eq!(s.replay, c.replay);
                }
            }
            (Err(x), Err(y)) => {
                assert_eq!(x, y);
                audit_refusal(f, &a, *i, p, y).unwrap();
                refused += 1;
            }
            (x, y) => panic!("{x:?} {y:?}"),
        }
    }
    let old = || {
        for (f, i) in &cases {
            match compile(f, &a, *i, p) {
                Ok(c) => verify(f, &a, &c).unwrap(),
                Err(r) => {
                    audit_refusal(f, &a, *i, p, r).unwrap();
                }
            }
        }
    };
    let new = || {
        for (f, i) in &cases {
            match compile_optimal(f, &a, *i, p) {
                Ok(c) => verify_optimal(f, &a, *i, p, &c).unwrap(),
                Err(r) => {
                    audit_refusal(f, &a, *i, p, r).unwrap();
                }
            }
        }
    };
    old();
    new();
    let mut a_ms = Vec::new();
    let mut b_ms = Vec::new();
    for k in 0..12 {
        if k % 2 == 0 {
            let t = Instant::now();
            old();
            a_ms.push(t.elapsed().as_secs_f64() * 1000.);
            let t = Instant::now();
            new();
            b_ms.push(t.elapsed().as_secs_f64() * 1000.);
        } else {
            let t = Instant::now();
            new();
            b_ms.push(t.elapsed().as_secs_f64() * 1000.);
            let t = Instant::now();
            old();
            a_ms.push(t.elapsed().as_secs_f64() * 1000.);
        }
    }
    println!(
        "cases={} selected={} refused={} symbolic={} old_verified_candidates={} new_verified_candidates={} old_ms={:?} new_ms={:?}",
        cases.len(),
        selected,
        refused,
        symbol,
        selected * 27,
        checked + (selected - symbol) * 27,
        a_ms,
        b_ms
    );
}
