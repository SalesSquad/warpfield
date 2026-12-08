use warp_atlas::Atlas;
use warp_core::{Flight, InitialState};
use warp_intelligence_research::*;
const RAW: &[u8] = include_bytes!("../../../../public/living-atlas/world.wfa");
fn u32_at(p: usize) -> usize {
    u32::from_le_bytes(RAW[p..p + 4].try_into().unwrap()) as usize
}
fn obstacle_faces() -> Vec<([i64; 3], [i64; 3])> {
    let n = u32_at(92);
    let m = u32_at(96);
    let mut p = 104;
    for _ in 0..n {
        for _ in 0..2 {
            let l = u16::from_le_bytes(RAW[p..p + 2].try_into().unwrap()) as usize;
            p += 2 + l;
        }
        p += 24;
    }
    let mut boxes = Vec::new();
    for _ in 0..m {
        let b: [i64; 6] = std::array::from_fn(|i| {
            i64::from_le_bytes(RAW[p + 8 * i..p + 8 * (i + 1)].try_into().unwrap())
        });
        p += 48;
        boxes.push(([b[0], b[1], b[2]], [b[3], b[4], b[5]]));
    }
    boxes
}
fn main() {
    let atlas = Atlas::from_bytes(RAW).unwrap();
    let boxes = obstacle_faces();
    assert_eq!(boxes.len(), atlas.obstacle_count());
    let p = Policy {
        clearance: 32,
        max_error: 128,
        max_terminal_speed: 0,
    };
    let mut cases = 0;
    let mut passed = 0;
    let mut blocked = 0;
    let mut no_feasible = 0;
    let mut checked = 0;
    let mut collision = 0;
    let mut terminal = 0;
    let mut feasible = 0;
    let mut physics = 0;
    let mut mixed = 0;
    for (min, max) in boxes.iter().step_by(7).take(100) {
        let middle: [i64; 3] = std::array::from_fn(|i| min[i] + (max[i] - min[i]) / 2);
        for x in [
            min[0] - 160,
            min[0] - 64,
            middle[0],
            max[0] + 64,
            max[0] + 160,
        ] {
            for dir in [0, 2] {
                let f = Flight::with_state(InitialState {
                    position: [x, middle[1], middle[2]],
                    ..Default::default()
                })
                .unwrap();
                let i = Intent([dir, 1, 0, 0]);
                let before = f.snapshot();
                cases += 1;
                let outcomes = match compile(&f, &atlas, i, p) {
                    Ok(c) => {
                        execute_sandbox(&f, &atlas, i, p, &c).unwrap();
                        passed += 1;
                        if c.outcomes
                            .iter()
                            .any(|o| matches!(o, Outcome::Collision(_)))
                        {
                            mixed += 1;
                        }
                        c.outcomes
                    }
                    Err(r @ Refusal::Blocked) => {
                        blocked += 1;
                        audit_refusal(&f, &atlas, i, p, r).unwrap()
                    }
                    Err(r @ Refusal::NoFeasible) => {
                        no_feasible += 1;
                        audit_refusal(&f, &atlas, i, p, r).unwrap()
                    }
                    Err(e) => panic!("unexpected {e:?}"),
                };
                assert_eq!(before, f.snapshot());
                checked += outcomes.len();
                for o in outcomes {
                    match o {
                        Outcome::Feasible(_) => feasible += 1,
                        Outcome::Collision(_) => collision += 1,
                        Outcome::Terminal => terminal += 1,
                        Outcome::Physics => physics += 1,
                    }
                }
            }
        }
    }
    // Also cross the top faces from above with both ascent and descent.
    for (min, max) in boxes.iter().step_by(7).take(100) {
        let middle: [i64; 3] = std::array::from_fn(|i| min[i] + (max[i] - min[i]) / 2);
        for height in [64, 160, 240, 352] {
            for dir in [0, 2] {
                let f = Flight::with_state(InitialState {
                    position: [middle[0], max[1] + height, middle[2]],
                    ..Default::default()
                })
                .unwrap();
                let i = Intent([1, dir, 0, 0]);
                let before = f.snapshot();
                cases += 1;
                let outcomes = match compile(&f, &atlas, i, p) {
                    Ok(c) => {
                        execute_sandbox(&f, &atlas, i, p, &c).unwrap();
                        passed += 1;
                        if c.outcomes
                            .iter()
                            .any(|o| matches!(o, Outcome::Collision(_)))
                        {
                            mixed += 1;
                        }
                        c.outcomes
                    }
                    Err(r @ Refusal::Blocked) => {
                        blocked += 1;
                        audit_refusal(&f, &atlas, i, p, r).unwrap()
                    }
                    Err(r @ Refusal::NoFeasible) => {
                        no_feasible += 1;
                        audit_refusal(&f, &atlas, i, p, r).unwrap()
                    }
                    Err(e) => panic!("unexpected {e:?}"),
                };
                assert_eq!(before, f.snapshot());
                checked += outcomes.len();
                for o in outcomes {
                    match o {
                        Outcome::Feasible(_) => feasible += 1,
                        Outcome::Collision(_) => collision += 1,
                        Outcome::Terminal => terminal += 1,
                        Outcome::Physics => physics += 1,
                    }
                }
            }
        }
    }
    assert_eq!(cases, passed + blocked + no_feasible);
    assert_eq!(checked, feasible + collision + terminal + physics);
    assert!(collision > 0 && blocked > 0 && no_feasible > 0 && passed > 0);
    println!(
        "{{\"schema\":\"warpfield.intelligence-obstacle-campaign/v1\",\"cases\":{},\"verifiedSandboxExecutions\":{},\"verifiedInitialBlocked\":{},\"verifiedNoFeasible\":{},\"candidateOutcomes\":{},\"feasible\":{},\"collision\":{},\"terminal\":{},\"physics\":{},\"acceptedWithRejectedCollisions\":{}}}",
        cases, passed, blocked, no_feasible, checked, feasible, collision, terminal, physics, mixed
    );
}
