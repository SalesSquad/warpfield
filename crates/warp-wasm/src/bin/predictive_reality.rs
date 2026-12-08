use warp_core::{Flight, InitialState};
use warp_wasm::{
    Scene,
    predictive_reality::{Action, Future, Predictor, Work, reference, verify},
};
fn action(speed: i32, yaw: i32, pitch: i32) -> Action {
    Action {
        speed,
        yaw,
        pitch,
        boost: false,
    }
}
fn branches() -> Vec<Vec<Action>> {
    (0..96)
        .map(|i| {
            (0..96)
                .map(|t| {
                    if t < 64 {
                        action(600, 0, 0)
                    } else if t < 80 {
                        action(600, ((i % 8) as i32 - 4) * 64, 0)
                    } else {
                        action(500 + (i / 8) as i32 * 30, 0, ((i % 8) as i32 - 4) * 32)
                    }
                })
                .collect()
        })
        .collect()
}
fn campaign(
    cap: usize,
    f: &Flight,
    sets: &[(Scene, i64, Vec<Vec<Action>>)],
) -> (Vec<Vec<Future>>, Vec<Work>, f64) {
    let mut engine = Predictor::new(cap).unwrap();
    let mut outputs = Vec::new();
    let mut work = Vec::new();
    let time = std::time::Instant::now();
    for (s, m, b) in sets {
        let (v, w) = engine.forecast(f, *s, *m, b).unwrap();
        outputs.push(v);
        work.push(w);
    }
    (outputs, work, time.elapsed().as_secs_f64() * 1000.)
}
fn main() {
    let f = Flight::new().unwrap();
    let s = Scene::new(0, [0; 3]).unwrap();
    let b = branches();
    let mut edit = b.clone();
    edit[0][95].speed = 799;
    let sets = vec![
        (s, 1024, b.clone()),
        (s, 1024, edit.clone()),
        (Scene::new(1, [0; 3]).unwrap(), 1024, edit.clone()),
        (s, 2048, edit),
    ];
    let (a, wa, _) = campaign(0, &f, &sets);
    let (v, w, _) = campaign(65536, &f, &sets);
    assert_eq!(a, v);
    let mut branches = 0;
    let mut poses = 0;
    let mut collisions = 0;
    for ((s, m, b), out) in sets.iter().zip(&v) {
        verify(&f, *s, *m, b, out).unwrap();
        branches += out.len();
        poses += out.iter().map(|x| x.poses.len()).sum::<usize>();
        collisions += out.iter().filter(|x| x.collision.is_some()).count();
    }
    // Moving-object crossing cases at different phases, with full reference.
    let mut dynamic = 0;
    let mut dynamic_collisions = 0;
    for seed in [0u32, 4, 8, 12, 16, 20, 24, 28] {
        let scene = Scene::new(seed, [0; 3]).unwrap();
        for x in [20_000, 25_000, 30_000] {
            let f = Flight::with_state(InitialState {
                position: [x, -40_000, 50_000],
                heading: 250000,
                ..Default::default()
            })
            .unwrap();
            let b = vec![
                vec![action(4000, 0, 0); 32],
                vec![action(0, 0, 0); 32],
                vec![action(3000, 0, 0); 32],
            ];
            let mut e = Predictor::new(65536).unwrap();
            let a = e.forecast(&f, scene, 1024, &b).map(|v| v.0);
            let r = reference(&f, scene, 1024, &b);
            assert_eq!(a, r);
            dynamic += 1;
            if let Ok(v) = a {
                dynamic_collisions += v.iter().filter(|x| x.collision.is_some()).count();
            }
        }
    }
    assert!(dynamic_collisions > 0);
    let mut raw0 = Vec::new();
    let mut raw1 = Vec::new();
    for i in 0..12 {
        for cap in if i % 2 == 0 { [0, 65536] } else { [65536, 0] } {
            let (out, _, ms) = campaign(cap, &f, &sets);
            assert_eq!(out, v);
            if cap == 0 {
                raw0.push(ms)
            } else {
                raw1.push(ms)
            }
        }
    }
    let med = |a: &[f64]| {
        let mut b = a.to_vec();
        b.sort_by(f64::total_cmp);
        (b[5] + b[6]) / 2.
    };
    let arr = |x: &[f64]| {
        x.iter()
            .map(|v| format!("{v:.6}"))
            .collect::<Vec<_>>()
            .join(",")
    };
    let counts = |x: &[Work]| {
        x.iter().map(|w|format!("{{\"physicsMisses\":{},\"physicsHits\":{},\"geometryMisses\":{},\"geometryHits\":{},\"evictions\":{},\"prefixReused\":{}}}",w.physics_misses,w.physics_hits,w.geometry_misses,w.geometry_hits,w.evictions,w.prefix_reused)).collect::<Vec<_>>().join(",")
    };
    println!(
        "{{\"schema\":\"warpfield.predictive-reality-native/v1\",\"branches\":{branches},\"exactPoses\":{poses},\"collisions\":{collisions},\"dynamicCases\":{dynamic},\"dynamicCollisions\":{dynamic_collisions},\"uncachedWork\":[{}],\"cachedWork\":[{}],\"uncachedMs\":[{}],\"cachedMs\":[{}],\"uncachedMedianMs\":{:.6},\"cachedMedianMs\":{:.6}}}",
        counts(&wa),
        counts(&w),
        arr(&raw0),
        arr(&raw1),
        med(&raw0),
        med(&raw1)
    );
}
