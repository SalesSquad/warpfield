use warp_atlas::{Aabb, Atlas, Destination, Identity, LinkPolicy};
use warp_core::{Flight, FlightCommand, InitialState};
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
fn policy() -> Policy {
    Policy {
        clearance: 0,
        max_error: 128,
        max_terminal_speed: 0,
    }
}
#[test]
fn exact_rank_and_sandbox() {
    let f = Flight::new().unwrap();
    let a = fixture(vec![]);
    let i = Intent([2, 0, 1, 2]);
    let p = policy();
    let before = f.snapshot();
    let c = compile(&f, &a, i, p).unwrap();
    verify(&f, &a, &c).unwrap();
    let r = execute_sandbox(&f, &a, i, p, &c).unwrap();
    assert_eq!(r.final_pose.position, [256, -256, 0]);
    assert_eq!(r.final_pose.velocity, [0; 3]);
    assert_eq!(r.regret_vs_nominal, Some(32768));
    assert_eq!(f.snapshot(), before);
    assert_eq!(c.outcomes.len(), 27);
    assert_eq!(r.final_pose.tick, f.tick() + 8);
}
#[test]
fn collision_and_no_feasible() {
    let f = Flight::new().unwrap();
    let a = fixture(vec![
        Aabb::new([1, -1000, -1000], [1000, 1000, 1000]).unwrap(),
    ]);
    assert_eq!(
        compile(&f, &a, Intent([2, 1, 0, 0]), policy()),
        Err(Refusal::NoFeasible)
    );
    let blocked = fixture(vec![Aabb::new([-1, -1, -1], [1, 1, 1]).unwrap()]);
    assert_eq!(
        compile(&f, &blocked, Intent([1, 1, 0, 0]), policy()),
        Err(Refusal::Blocked)
    );
}
#[test]
fn tampered_and_stale_refuse() {
    let mut f = Flight::new().unwrap();
    let a = fixture(vec![]);
    let i = Intent([2, 0, 1, 2]);
    let p = policy();
    let c = compile(&f, &a, i, p).unwrap();
    let mut x = c.clone();
    x.commands[0].acceleration[0] += 1;
    assert!(verify(&f, &a, &x).is_err());
    let mut x = c.clone();
    x.outcomes[0] = Outcome::Terminal;
    assert!(verify(&f, &a, &x).is_err());
    let mut x = c.clone();
    x.replay[0] ^= 1;
    assert!(verify(&f, &a, &x).is_err());
    let mut x = c.clone();
    x.poses[1].position[0] += 1;
    assert!(verify(&f, &a, &x).is_err());
    let mut x = c.clone();
    x.final_digest ^= 1;
    assert!(verify(&f, &a, &x).is_err());
    assert!(execute_sandbox(&f, &a, Intent([0, 0, 1, 2]), p, &c).is_err());
    assert!(execute_sandbox(&f, &a, i, Policy { clearance: 1, ..p }, &c).is_err());
    f.apply(FlightCommand {
        command_id: 999,
        expected_tick: f.tick(),
        acceleration: [0; 3],
        yaw_delta: 0,
        pitch_delta: 0,
        boost: false,
    })
    .unwrap();
    assert_eq!(verify(&f, &a, &c), Err(Refusal::Stale));
}
#[test]
fn semantic_proof_does_not_grant_authority() {
    use semantic::{Atom, Compiler};
    let lex = include_str!("../../semantic-proof-20261208/dictionary.tsv")
        .lines()
        .map(|l| {
            let v: Vec<_> = l.split('\t').collect();
            Atom {
                axis: v[0].parse().unwrap(),
                value: v[1].parse().unwrap(),
                phrase: v[2].into(),
            }
        })
        .collect();
    let s = Compiler::new(lex, 450, 80).unwrap();
    let text = "NAV: turn right, descend, amber, calm";
    let proof = s.compile(text).unwrap();
    let i = from_semantic(&s, text, &proof).unwrap();
    assert_eq!(i, Intent([2, 0, 0, 0]));
    assert!(from_semantic(&s, "NAV: turn left, descend, amber, calm", &proof).is_err());
    let f = Flight::with_state(InitialState::default()).unwrap();
    let a = fixture(vec![]);
    let c = compile(&f, &a, i, policy()).unwrap();
    assert!(execute_sandbox(&f, &a, Intent([1, 1, 0, 0]), policy(), &c).is_err());
    assert!(execute_sandbox(&f, &a, i, policy(), &c).is_ok());
}
#[test]
fn atlas_identity_and_geometry_change() {
    let f = Flight::new().unwrap();
    let a = fixture(vec![]);
    let i = Intent([2, 1, 0, 0]);
    let p = policy();
    let c = compile(&f, &a, i, p).unwrap();
    // Same caller-declared identity, changed geometry: independent outcomes refuse.
    let changed = fixture(vec![Aabb::new([1, -10, -10], [1000, 10, 10]).unwrap()]);
    assert!(verify(&f, &changed, &c).is_err());
}
#[test]
fn invalid_bounds() {
    let f = Flight::new().unwrap();
    let a = fixture(vec![]);
    assert_eq!(
        compile(&f, &a, Intent([3, 1, 0, 0]), policy()),
        Err(Refusal::Invalid)
    );
    assert_eq!(
        compile(
            &f,
            &a,
            Intent([1, 1, 0, 0]),
            Policy {
                clearance: -1,
                ..policy()
            }
        ),
        Err(Refusal::Invalid)
    );
}
#[test]
fn exact_motion_equivalence_and_refusal_audit() {
    let f = Flight::new().unwrap();
    let a = fixture(vec![]);
    let p = policy();
    for (i, n) in [
        (Intent([1, 1, 0, 0]), 1),
        (Intent([2, 1, 0, 0]), 9),
        (Intent([2, 0, 0, 0]), 27),
    ] {
        let c = compile(&f, &a, i, p).unwrap();
        assert_eq!(c.distinct_forecasts, n);
        verify(&f, &a, &c).unwrap();
        let mut bad = c.clone();
        bad.distinct_forecasts += 1;
        assert!(verify(&f, &a, &bad).is_err());
        assert!(audit_refusal(&f, &a, i, p, Refusal::NoFeasible).is_err());
    }
    let a = fixture(vec![
        Aabb::new([1, -1000, -1000], [1000, 1000, 1000]).unwrap(),
    ]);
    let i = Intent([2, 1, 0, 0]);
    assert_eq!(compile(&f, &a, i, p), Err(Refusal::NoFeasible));
    let outcomes = audit_refusal(&f, &a, i, p, Refusal::NoFeasible).unwrap();
    assert_eq!(outcomes.len(), 27);
    assert!(outcomes.iter().all(|o| matches!(o, Outcome::Collision(_))));
}
#[test]
fn verified_hint_learning_is_order_only() {
    let a = fixture(vec![]);
    let p = policy();
    let i = Intent([2, 0, 0, 0]);
    let mut trainer = HintTrainer::new(&a);
    for x in 0..4 {
        let f = Flight::with_state(InitialState {
            position: [x * 1000, 0, 0],
            ..Default::default()
        })
        .unwrap();
        let c = compile(&f, &a, i, p).unwrap();
        trainer.observe(&f, &c).unwrap();
        assert!(trainer.observe(&f, &c).is_err());
    }
    let h = trainer.freeze();
    assert_eq!(h.contexts(), 1);
    let f = Flight::with_state(InitialState {
        position: [9999, 0, 0],
        ..Default::default()
    })
    .unwrap();
    let normal = compile(&f, &a, Intent([2, 0, 2, 2]), p).unwrap();
    assert_eq!(
        h.preferred(&f, Intent([2, 0, 2, 2]), p).unwrap(),
        Some(normal.winner)
    );
    assert_eq!(h.compile(&f, Intent([2, 0, 2, 2]), p).unwrap(), normal);
    assert_eq!(
        h.preferred(&f, i, Policy { clearance: 1, ..p }).unwrap(),
        None
    );
}
