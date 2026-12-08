use warp_atlas::{Aabb, Atlas, Destination, Identity, LinkPolicy};
use warp_core::{Flight, InitialState, POSITION_LIMIT, SPEED_LIMIT};
use warp_intelligence_research::symbolic::*;
use warp_intelligence_research::*;
fn fixture(boxes: Vec<Aabb>) -> Atlas {
    Atlas::new(
        Identity {
            source_revision: [1; 20],
            geometry_sha256: [2; 32],
            mapping_sha256: [3; 32],
        },
        vec![Destination {
            id: "goal".into(),
            label: "Goal".into(),
            position: [1000, 1000, 0],
        }],
        boxes,
        vec![],
        LinkPolicy::Visibility,
    )
    .unwrap()
}
fn compare(f: &Flight, a: &Atlas, i: Intent, p: Policy) -> Option<Decision> {
    let before = f.snapshot();
    let old = compile(f, a, i, p);
    let new = compile_optimal(f, a, i, p);
    let result = match (old, new) {
        (Ok(o), Ok(n)) => {
            verify(f, a, &o).unwrap();
            verify_optimal(f, a, i, p, &n).unwrap();
            assert_eq!(n.winner(), o.winner);
            assert_eq!(n.digest(), o.final_digest);
            if let Decision::Symbolic(c) = &n {
                assert_eq!(c.commands, o.commands);
                assert_eq!(c.poses, o.poses);
                assert_eq!(c.replay, o.replay);
            }
            Some(n)
        }
        (Err(x), Err(y)) => {
            assert_eq!(x, y);
            audit_refusal(f, a, i, p, y).unwrap();
            None
        }
        (x, y) => panic!("different decisions: {x:?} vs {y:?}"),
    };
    assert_eq!(f.snapshot(), before);
    result
}
#[test]
fn actual_atlas_and_moving_initial_states() {
    let a = Atlas::from_bytes(include_bytes!("../../../public/living-atlas/world.wfa")).unwrap();
    let p = Policy {
        clearance: 32,
        max_error: 128,
        max_terminal_speed: 16,
    };
    for d in a.destinations() {
        for v in [[0; 3], [3, -5, 2], [-16, 16, -16]] {
            let f = Flight::with_state(InitialState {
                position: d.position,
                velocity: v,
                ..Default::default()
            })
            .unwrap();
            for x in 0..3 {
                for y in 0..3 {
                    compare(&f, &a, Intent([x, y, 1, 2]), p);
                }
            }
        }
    }
}
#[test]
fn clamps_fallback_and_obstacle_prefix() {
    let p = Policy {
        clearance: 0,
        max_error: 128,
        max_terminal_speed: 16,
    };
    let a = fixture(vec![]);
    for (pos, vel) in [
        ([POSITION_LIMIT - 1, 0, 0], [0; 3]),
        ([0; 3], [SPEED_LIMIT, 0, 0]),
    ] {
        let f = Flight::with_state(InitialState {
            position: pos,
            velocity: vel,
            ..Default::default()
        })
        .unwrap();
        for x in 0..3 {
            if let Some(d) = compare(&f, &a, Intent([x, 1, 0, 0]), p) {
                assert!(matches!(d, Decision::Full(_)));
            }
        }
    }
    for x in 1..=270 {
        let a = fixture(vec![Aabb::new([x, -100, -2], [x, 100, 2]).unwrap()]);
        let f = Flight::new().unwrap();
        compare(&f, &a, Intent([2, 2, 0, 0]), p);
    }
}
#[test]
fn tampering_and_same_identity_changed_geometry() {
    let a = fixture(vec![]);
    let f = Flight::new().unwrap();
    let i = Intent([2, 2, 0, 0]);
    let p = Policy {
        clearance: 0,
        max_error: 128,
        max_terminal_speed: 0,
    };
    let Decision::Symbolic(c) = compile_optimal(&f, &a, i, p).unwrap() else {
        panic!()
    };
    let mut bad = c.clone();
    bad.winner.id = (bad.winner.id + 1) % 27;
    assert!(verify_optimal(&f, &a, i, p, &Decision::Symbolic(bad)).is_err());
    let mut bad = c.clone();
    bad.collisions.push((0, 2));
    assert!(verify_optimal(&f, &a, i, p, &Decision::Symbolic(bad)).is_err());
    let mut bad = c.clone();
    bad.replay[0] ^= 1;
    assert!(verify_optimal(&f, &a, i, p, &Decision::Symbolic(bad)).is_err());
    let blocked = fixture(vec![Aabb::new([1, 1, -1], [300, 300, 1]).unwrap()]);
    assert!(verify_optimal(&f, &blocked, i, p, &Decision::Symbolic(c)).is_err());
}

#[test]
fn superior_collision_must_be_proven_before_accepting_second_best() {
    let a = fixture(vec![Aabb::new([250, -1000, -2], [250, 1000, 2]).unwrap()]);
    let f = Flight::new().unwrap();
    let i = Intent([2, 2, 0, 0]);
    let p = Policy {
        clearance: 0,
        max_error: 128,
        max_terminal_speed: 0,
    };
    let Some(Decision::Symbolic(c)) = compare(&f, &a, i, p) else {
        panic!("expected a safe lower-ranked candidate")
    };
    assert!(!c.collisions.is_empty());
    let mut bad = c.clone();
    bad.collisions.pop();
    assert!(verify_optimal(&f, &a, i, p, &Decision::Symbolic(bad)).is_err());
    let mut bad = c;
    bad.collisions[0].1 += 1;
    assert!(verify_optimal(&f, &a, i, p, &Decision::Symbolic(bad)).is_err());
}
