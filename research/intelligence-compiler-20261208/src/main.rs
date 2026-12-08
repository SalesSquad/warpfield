use warp_atlas::Atlas;
use warp_core::{Flight, InitialState};
use warp_intelligence_research::*;
fn main() {
    let atlas =
        Atlas::from_bytes(include_bytes!("../../../public/living-atlas/world.wfa")).unwrap();
    let mut cases = 0;
    let mut passed = 0;
    let mut blocked = 0;
    let mut no_feasible = 0;
    let mut candidates = 0;
    let mut distinct_forecasts = 0;
    let mut collision = 0;
    let mut terminal = 0;
    let mut physics = 0;
    let mut feasible = 0;
    let mut ticks = 0;
    let mut improved = 0;
    let mut regret = 0u128;
    let mut selected = 0;
    let mut semantic_cases = 0;
    let lex = include_str!("../../semantic-proof-20261208/dictionary.tsv")
        .lines()
        .map(|l| {
            let v: Vec<_> = l.split('\t').collect();
            semantic::Atom {
                axis: v[0].parse().unwrap(),
                value: v[1].parse().unwrap(),
                phrase: v[2].into(),
            }
        })
        .collect();
    let compiler = semantic::Compiler::new(lex, 450, 80).unwrap();
    let policy = Policy {
        clearance: 32,
        max_error: 128,
        max_terminal_speed: 0,
    };
    let start = std::time::Instant::now();
    for d in atlas.destinations().iter().take(24) {
        for height in [0, 512, 2048, 8192] {
            for x in 0..3 {
                for y in 0..3 {
                    let text = format!(
                        "NAV: {}, {}, amber, calm",
                        ["turn left", "straight", "turn right"][x],
                        ["descend", "level", "climb"][y]
                    );
                    let proof = compiler.compile(&text).unwrap();
                    let intent = from_semantic(&compiler, &text, &proof).unwrap();
                    assert_eq!(intent.0, [x as u8, y as u8, 0, 0]);
                    semantic_cases += 1;
                    let mut position = d.position;
                    position[1] += height;
                    let f = Flight::with_state(InitialState {
                        position,
                        ..Default::default()
                    })
                    .unwrap();
                    let old = f.snapshot();
                    cases += 1;
                    match compile(&f, &atlas, intent, policy) {
                        Ok(c) => {
                            let r = execute_sandbox(&f, &atlas, intent, policy, &c).unwrap();
                            assert_eq!(old, f.snapshot());
                            passed += 1;
                            candidates += c.outcomes.len();
                            distinct_forecasts += c.distinct_forecasts;
                            ticks += c.commands.len();
                            selected += usize::from(c.winner != 0);
                            if let Some(v) = r.regret_vs_nominal {
                                if v > 0 {
                                    improved += 1;
                                    regret += v;
                                }
                            }
                            for o in c.outcomes {
                                match o {
                                    Outcome::Feasible(_) => feasible += 1,
                                    Outcome::Collision(_) => collision += 1,
                                    Outcome::Terminal => terminal += 1,
                                    Outcome::Physics => physics += 1,
                                }
                            }
                        }
                        Err(Refusal::Blocked) => blocked += 1,
                        Err(Refusal::NoFeasible) => no_feasible += 1,
                        Err(e) => panic!("unexpected {e:?}"),
                    }
                }
            }
        }
    }
    assert_eq!(cases, passed + blocked + no_feasible);
    assert_eq!(candidates, feasible + collision + terminal + physics);
    assert!(passed > 0);
    println!(
        "{{\"schema\":\"warpfield.intelligence-compiler-campaign/v1\",\"atlasDestinations\":{},\"atlasProxies\":{},\"cases\":{},\"semanticVerified\":{},\"verifiedSandboxExecutions\":{},\"initialBlocked\":{},\"noFeasible\":{},\"verifiedCandidateOutcomes\":{},\"distinctForecasts\":{},\"feasible\":{},\"collision\":{},\"terminal\":{},\"physics\":{},\"selectedTicks\":{},\"differentFromNominal\":{},\"improvedFeasibleNominal\":{},\"nominalSquaredErrorReduction\":{},\"elapsedMs\":{:.3}}}",
        atlas.destinations().len(),
        atlas.obstacle_count(),
        cases,
        semantic_cases,
        passed,
        blocked,
        no_feasible,
        candidates,
        distinct_forecasts,
        feasible,
        collision,
        terminal,
        physics,
        ticks,
        selected,
        improved,
        regret,
        start.elapsed().as_secs_f64() * 1000.
    );
}
