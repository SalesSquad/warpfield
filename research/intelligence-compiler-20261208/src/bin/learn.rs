use warp_atlas::Atlas;
use warp_core::{Flight, InitialState};
use warp_intelligence_research::*;
fn main() {
    let atlas =
        Atlas::from_bytes(include_bytes!("../../../../public/living-atlas/world.wfa")).unwrap();
    let p = Policy {
        clearance: 32,
        max_error: 128,
        max_terminal_speed: 0,
    };
    let mut trainer = HintTrainer::new(&atlas);
    let mut trained = 0;
    for d in atlas.destinations().iter().take(24) {
        for x in 0..3 {
            for y in 0..3 {
                let mut position = d.position;
                position[1] += 8192;
                let f = Flight::with_state(InitialState {
                    position,
                    ..Default::default()
                })
                .unwrap();
                let i = Intent([x, y, 0, 0]);
                let c = compile(&f, &atlas, i, p).unwrap();
                trainer.observe(&f, &c).unwrap();
                trained += 1;
            }
        }
    }
    let hints = trainer.freeze();
    let mut cases = 0;
    let mut preferred = 0;
    let mut nominal = 0;
    let mut exact = 0;
    let mut no_hint = 0;
    let mut refused = 0;
    for d in atlas.destinations().iter().skip(24) {
        for height in [0, 512, 2048, 8192] {
            for x in 0..3 {
                for y in 0..3 {
                    let mut position = d.position;
                    position[1] += height;
                    let f = Flight::with_state(InitialState {
                        position,
                        ..Default::default()
                    })
                    .unwrap();
                    let i = Intent([x, y, 2, 2]);
                    cases += 1;
                    let a = compile(&f, &atlas, i, p);
                    let b = hints.compile(&f, i, p);
                    assert_eq!(a, b);
                    exact += 1;
                    match b {
                        Ok(c) => {
                            execute_sandbox(&f, &atlas, i, p, &c).unwrap();
                            nominal += usize::from(c.winner == 0);
                            match hints.preferred(&f, i, p).unwrap() {
                                Some(id) => preferred += usize::from(id == c.winner),
                                None => no_hint += 1,
                            }
                        }
                        Err(r @ Refusal::Blocked) | Err(r @ Refusal::NoFeasible) => {
                            audit_refusal(&f, &atlas, i, p, r).unwrap();
                            refused += 1
                        }
                        Err(e) => panic!("{e:?}"),
                    }
                }
            }
        }
    }
    assert_eq!(cases, exact);
    assert!(preferred > nominal);
    println!(
        "{{\"schema\":\"warpfield.intelligence-hint-campaign/v1\",\"verifiedTrainingPlans\":{},\"contexts\":{},\"heldoutCases\":{},\"identicalFinalDecisions\":{},\"nominalFirstChoiceOptimal\":{},\"learnedFirstChoiceOptimal\":{},\"noHint\":{},\"refused\":{}}}",
        trained,
        hints.contexts(),
        cases,
        exact,
        nominal,
        preferred,
        no_hint,
        refused
    );
}
