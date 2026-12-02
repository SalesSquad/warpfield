//! Run actual admitted WFA pack through existing V7 Flight ABI.
//! Independent input byte hash verified by caller; no synthetic substitute.
use std::{env, fs};
use warp_wasm::{
    wf_atlas_commit, wf_atlas_count, wf_atlas_destination, wf_atlas_get, wf_atlas_install,
    wf_atlas_load_begin, wf_atlas_load_byte, wf_atlas_program_add, wf_atlas_program_begin,
    wf_atlas_program_finalize, wf_atlas_step, wf_atlas_visit, wf_atlas_waypoint, wf_get, wf_init,
    wf_step,
};
fn main() {
    let args: Vec<String> = env::args().collect();
    assert!(args.len() >= 2);
    let bytes = fs::read(&args[1]).unwrap();
    assert_eq!(wf_init(), 1);
    assert_eq!(wf_atlas_load_begin(bytes.len() as i32), 1);
    for (i, &b) in bytes.iter().enumerate() {
        assert_eq!(wf_atlas_load_byte(i as i32, i32::from(b)), 1)
    }
    assert_eq!(wf_atlas_install(), 1);
    let n = wf_atlas_count();
    println!("DESTINATIONS={n}");
    let mut ids: Vec<i32> = args[2..].iter().map(|s| s.parse().unwrap()).collect();
    if ids.is_empty() {
        ids = (0..n)
            .filter(|&i| (0..3).any(|j| wf_atlas_destination(i, j) != 0))
            .take(3)
            .collect();
    }
    assert!(!ids.is_empty());
    assert_eq!(wf_atlas_program_begin(), 1);
    for &i in &ids {
        assert_eq!(wf_atlas_program_add(i, 3), 1)
    }
    let start = wf_get(10);
    assert_eq!(wf_atlas_program_finalize(), 1);
    assert_eq!(wf_get(10), start);
    let ticks = wf_atlas_get(0);
    let end = wf_atlas_get(2);
    let work = wf_atlas_get(4);
    assert_eq!(wf_atlas_get(3), ticks + 1);
    assert_eq!(wf_atlas_commit(start, end), 1);
    assert_eq!(wf_step(0, 0, 0, 0), 0);
    for k in 0..ticks {
        assert_eq!(wf_atlas_step(), 1);
        for j in 0..3 {
            assert_eq!(wf_get(j + 1), wf_atlas_waypoint((k + 1) as i32, j))
        }
    }
    assert_eq!(wf_get(10), end);
    assert_eq!(wf_atlas_get(7), 1);
    assert_eq!(wf_atlas_get(9), ids.len() as i64);
    for (i, &id) in ids.iter().enumerate() {
        assert_eq!(wf_atlas_visit(i as i32, 0), id as i64);
        assert_eq!(wf_atlas_visit(i as i32, 2), 1)
    }
    println!(
        "ATLAS_MISSION_OK visits={} ticks={} work={} start={:016x} end={:016x}",
        ids.len(),
        ticks,
        work,
        start as u64,
        end as u64
    );
}
