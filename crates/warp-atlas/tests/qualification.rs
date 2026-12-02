use std::time::Instant;
use warp_atlas::*;

const RAW: &[u8] = include_bytes!("fixtures/world.wfa");
fn fixture() -> Atlas {
    Atlas::from_bytes(RAW).unwrap()
}
fn identity() -> Identity {
    Identity {
        source_revision: [3; 20],
        geometry_sha256: [4; 32],
        mapping_sha256: [5; 32],
    }
}
fn dest(i: usize, p: Point) -> Destination {
    Destination {
        id: format!("p-{i:04}"),
        label: format!("Point {i}"),
        position: p,
    }
}
fn rng(s: &mut u64) -> u64 {
    *s ^= *s << 13;
    *s ^= *s >> 7;
    *s ^= *s << 17;
    *s
}
fn rnd(s: &mut u64, lo: i64, hi: i64) -> i64 {
    lo + (rng(s) % ((hi - lo + 1) as u64)) as i64
}
// Independent exact reference: test endpoints and intersection with each of
// the six face planes. Does not use interval/slab clipping or BVH.
fn face_oracle(a: Point, b: Point, bb: Aabb, r: i64) -> bool {
    let min = bb.min.map(|x| x - r);
    let max = bb.max.map(|x| x + r);
    let inside = |p: Point| (0..3).all(|j| p[j] >= min[j] && p[j] <= max[j]);
    if inside(a) || inside(b) {
        return true;
    }
    for i in 0..3 {
        let d = i128::from(b[i]) - i128::from(a[i]);
        if d == 0 {
            continue;
        }
        for face in [min[i], max[i]] {
            let mut n = i128::from(face) - i128::from(a[i]);
            let mut denom = d;
            if denom < 0 {
                denom = -denom;
                n = -n
            }
            if n < 0 || n > denom {
                continue;
            }
            if (0..3).all(|j| {
                let p = i128::from(a[j]) * denom + (i128::from(b[j]) - i128::from(a[j])) * n;
                p >= i128::from(min[j]) * denom && p <= i128::from(max[j]) * denom
            }) {
                return true;
            }
        }
    }
    false
}
#[test]
fn exact_slab_vs_independent_face_oracle_100000() {
    let mut s = 2026120201;
    for case in 0..100_000 {
        let scale = if case % 10 == 0 { 1_000_000_000 } else { 1 };
        let p: Point = std::array::from_fn(|_| rnd(&mut s, -950, 900) * scale);
        let q: Point = std::array::from_fn(|i| p[i] + rnd(&mut s, 0, 50) * scale);
        let bb = Aabb::new(p, q).unwrap();
        let a = std::array::from_fn(|_| rnd(&mut s, -1000, 1000) * scale);
        let b = std::array::from_fn(|_| rnd(&mut s, -1000, 1000) * scale);
        let r = rnd(&mut s, 0, 1000);
        let truth = face_oracle(a, b, bb, r);
        assert_eq!(
            segment_hits_proxy(a, b, bb, r).unwrap(),
            truth,
            "case {case}"
        );
        assert_eq!(
            segment_hits_proxy(b, a, bb, r).unwrap(),
            truth,
            "reverse case {case}"
        );
    }
}
#[test]
fn touching_and_degenerate_cases() {
    let b = Aabb::new([0, 0, 0], [10, 10, 10]).unwrap();
    assert!(segment_hits_proxy([-4, 10, 5], [14, 10, 5], b, 0).unwrap());
    assert!(!segment_hits_proxy([-4, 11, 5], [14, 11, 5], b, 0).unwrap());
    assert!(segment_hits_proxy([-4, 11, 5], [14, 11, 5], b, 1).unwrap());
    assert!(segment_hits_proxy([1, 1, 1], [1, 1, 1], b, 0).unwrap());
    assert!(!segment_hits_proxy([11, 1, 1], [11, 1, 1], b, 0).unwrap());
    assert!(segment_hits_proxy([0, 0, 0], [0, 0, 0], b, -1).is_err());
    assert!(segment_hits_proxy([i64::MAX, 0, 0], [0, 0, 0], b, 0).is_err());
    assert!(
        segment_hits_proxy(
            [0, 0, 0],
            [0, 0, 0],
            Aabb {
                min: [3; 3],
                max: [2; 3]
            },
            0
        )
        .is_err()
    );
}
#[test]
fn actual_glb_proxy_pack_and_route() {
    let a = fixture();
    assert_eq!(a.obstacle_count(), 2);
    assert_eq!(a.destinations().len(), 4);
    let r = a.plan([-8192, 0, 0], "goal", 256).unwrap();
    assert_eq!(
        r.waypoints,
        vec![
            [-8192, 0, 0],
            [-3072, 0, -8192],
            [3072, 0, -8192],
            [8192, 0, 0]
        ]
    );
    assert_eq!(r.length_units, 25466);
    a.verify_route(&r).unwrap();
    assert!(
        a.collides([-8192, 0, 0], [8192, 0, 0], 256, &mut QueryStats::default())
            .unwrap()
    );
    assert_eq!(a.plan([0, 0, 0], "goal", 256), Err(Error::BlockedEndpoint));
    assert_eq!(
        a.plan([-8192, 0, 0], "unknown", 0),
        Err(Error::UnknownDestination)
    );
    assert_eq!(
        a.plan([-8192, 0, 0], "goal", 8000),
        Err(Error::BlockedEndpoint)
    );
}
#[test]
fn trace_every_tick_and_tunneling_rejected() {
    let a = fixture();
    let r = a.plan([-8192, 0, 0], "goal", 256).unwrap();
    let trace = r
        .waypoints
        .iter()
        .enumerate()
        .map(|(i, &position)| TracePoint {
            tick: 21 + i as u64,
            position,
        })
        .collect::<Vec<_>>();
    let good = a.verify_trace(&r, &trace, 0).unwrap();
    assert_eq!(good.segments, 3);
    assert_eq!(good.visited, 4);
    let mut skip = trace.clone();
    skip[1].tick += 1;
    assert!(a.verify_trace(&r, &skip, 0).is_err());
    let tunnel = [
        TracePoint {
            tick: 21,
            position: r.waypoints[0],
        },
        TracePoint {
            tick: 22,
            position: *r.waypoints.last().unwrap(),
        },
    ];
    assert_eq!(
        a.verify_trace(&r, &tunnel, 0),
        Err(Error::Collision { tick: 22 })
    );
    let mut stale = r.clone();
    stale.identity.geometry_sha256[0] ^= 1;
    assert_eq!(a.verify_route(&stale), Err(Error::Identity));
    let mut false_route = r.clone();
    false_route.waypoints = vec![r.waypoints[0], *r.waypoints.last().unwrap()];
    false_route.length_units = 16384;
    assert!(a.verify_route(&false_route).is_err());
    assert!(a.verify_trace(&r, &trace[..3], 0).is_err());
}
#[test]
fn all_truncated_packs_and_trailing_data_rejected() {
    for i in 0..RAW.len() {
        assert!(Atlas::from_bytes(&RAW[..i]).is_err(), "prefix {i}");
    }
    let mut v = RAW.to_vec();
    v.push(0);
    assert!(Atlas::from_bytes(&v).is_err());
    let mut v = RAW.to_vec();
    v[4] = 2;
    assert!(Atlas::from_bytes(&v).is_err());
    let mut v = RAW.to_vec();
    v[92..96].copy_from_slice(&u32::MAX.to_le_bytes());
    assert!(Atlas::from_bytes(&v).is_err());
}
#[test]
fn explicit_links_and_forged_shortcuts() {
    let points = vec![
        dest(0, [0, 0, 0]),
        dest(1, [0, 100, 0]),
        dest(2, [100, 100, 0]),
    ];
    let a = Atlas::new(
        identity(),
        points.clone(),
        vec![],
        vec![(0, 1), (1, 2)],
        LinkPolicy::Authored,
    )
    .unwrap();
    let r = a.plan([0, 0, 0], "p-0002", 0).unwrap();
    assert_eq!(r.length_units, 200);
    let mut forged = r.clone();
    forged.waypoints = vec![[0, 0, 0], [100, 100, 0]];
    forged.length_units = 142;
    assert!(a.verify_route(&forged).is_err());
    let b = Atlas::new(identity(), points, vec![], vec![], LinkPolicy::Visibility).unwrap();
    assert_eq!(b.plan([0, 0, 0], "p-0002", 0).unwrap().length_units, 142);
}
#[test]
fn visibility_astar_matches_independent_floyd_warshall_512_worlds() {
    let mut seed = 2026120202;
    let mut solved = 0;
    let mut unreachable = 0;
    for world in 0..512 {
        let mut points = vec![dest(0, [-100, 0, 0]), dest(1, [100, 0, 0])];
        for i in 2..12 {
            points.push(dest(
                i,
                [
                    rnd(&mut seed, -120, 120),
                    rnd(&mut seed, -100, 100),
                    i as i64 * 5,
                ],
            ));
        }
        let mut boxes = Vec::new();
        for _ in 0..8 {
            let p = std::array::from_fn(|_| rnd(&mut seed, -80, 80));
            let q = std::array::from_fn(|i| p[i] + rnd(&mut seed, 5, 50));
            boxes.push(Aabb::new(p, q).unwrap());
        }
        let a = Atlas::new(
            identity(),
            points.clone(),
            boxes.clone(),
            vec![],
            LinkPolicy::Visibility,
        )
        .unwrap();
        let n = points.len();
        let r = 5;
        let mut cost = vec![vec![u64::MAX; n]; n];
        for i in 0..n {
            cost[i][i] = 0;
            for j in 0..n {
                if i != j
                    && !boxes
                        .iter()
                        .any(|b| face_oracle(points[i].position, points[j].position, *b, r))
                {
                    let sq = (0..3)
                        .map(|k| (points[i].position[k] - points[j].position[k]).pow(2))
                        .sum::<i64>();
                    cost[i][j] = (sq as f64).sqrt().ceil() as u64;
                }
            }
        }
        for k in 0..n {
            for i in 0..n {
                for j in 0..n {
                    cost[i][j] = cost[i][j].min(cost[i][k].saturating_add(cost[k][j]));
                }
            }
        }
        let res = a.plan(points[0].position, &points[1].id, r);
        if cost[0][1] == u64::MAX {
            assert!(
                matches!(res, Err(Error::Unreachable | Error::BlockedEndpoint)),
                "world {world}"
            );
            unreachable += 1;
        } else {
            let route = res.unwrap();
            assert_eq!(route.length_units, cost[0][1], "world {world}");
            solved += 1;
        }
    }
    assert_eq!(solved + unreachable, 512);
    println!("FLOYD_ORACLE worlds=512 solved={solved} unreachable={unreachable}");
}
#[test]
fn bvh_qualification_12000_queries() {
    let mut seed = 2026120203;
    let mut boxes = Vec::new();
    for x in 0..16 {
        for y in 0..16 {
            for z in 0..16 {
                let p = [x * 5000, y * 5000, z * 5000];
                boxes.push(Aabb::new(p, [p[0] + 1200, p[1] + 1200, p[2] + 1200]).unwrap());
            }
        }
    }
    let t = Instant::now();
    let a = Atlas::new(
        identity(),
        vec![dest(0, [-100, 0, 0])],
        boxes,
        vec![],
        LinkPolicy::Visibility,
    )
    .unwrap();
    let build_ms = t.elapsed().as_secs_f64() * 1000.;
    let queries = (0..12_000)
        .map(|_| {
            let p = std::array::from_fn(|_| rnd(&mut seed, -1000, 80_000));
            let q = std::array::from_fn(|i| p[i] + rnd(&mut seed, -3000, 3000));
            (p, q, rnd(&mut seed, 0, 500))
        })
        .collect::<Vec<_>>();
    let mut linear = Vec::with_capacity(queries.len());
    let mut tree = Vec::with_capacity(queries.len());
    let mut s_linear = QueryStats::default();
    let mut s_tree = QueryStats::default();
    let t = Instant::now();
    for &(p, q, r) in &queries {
        linear.push(a.collides_linear(p, q, r, &mut s_linear).unwrap());
    }
    let linear_ms = t.elapsed().as_secs_f64() * 1000.;
    let t = Instant::now();
    for &(p, q, r) in &queries {
        tree.push(a.collides(p, q, r, &mut s_tree).unwrap());
    }
    let tree_ms = t.elapsed().as_secs_f64() * 1000.;
    assert_eq!(linear, tree);
    assert!(s_tree.proxy_tests < s_linear.proxy_tests);
    println!(
        "BVH_RECEIPT {{\"queries\":{},\"proxies\":{},\"matches\":{},\"collisions\":{},\"buildMs\":{},\"linearMs\":{},\"bvhMs\":{},\"linearProxyTests\":{},\"bvhProxyTests\":{},\"bvhBroadNodes\":{}}}",
        queries.len(),
        a.obstacle_count(),
        tree.len(),
        tree.iter().filter(|&&b| b).count(),
        build_ms,
        linear_ms,
        tree_ms,
        s_linear.proxy_tests,
        s_tree.proxy_tests,
        s_tree.broad_nodes
    );
}
