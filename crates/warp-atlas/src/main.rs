use std::{env, fs, process};
use warp_atlas::{Atlas, Point};
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
fn run() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.len() != 7 || args[0] != "plan" {
        return Err("usage: atlas-route plan WORLD.wfa X Y Z GOAL_ID CLEARANCE_FIXED_UNITS".into());
    }
    let meta = fs::metadata(&args[1])?;
    if meta.len() > warp_atlas::MAX_BYTES as u64 {
        return Err("pack too large".into());
    }
    let atlas = Atlas::from_bytes(&fs::read(&args[1])?)?;
    let start: Point = [args[2].parse()?, args[3].parse()?, args[4].parse()?];
    let route = atlas.plan(start, &args[5], args[6].parse()?)?;
    let id = route.identity;
    let points = route
        .waypoints
        .iter()
        .map(|p| format!("[{},{},{}]", p[0], p[1], p[2]))
        .collect::<Vec<_>>()
        .join(",");
    println!(
        "{{\"schema\":\"warpfield.atlas-route.v1\",\"sourceRevision\":\"{}\",\"geometrySha256\":\"{}\",\"mappingSha256\":\"{}\",\"goalId\":\"{}\",\"clearance\":{},\"waypoints\":[{}],\"lengthUnits\":{},\"expanded\":{},\"proxyTests\":{},\"qualification\":\"geometric proposal against declared conservative proxies; authoritative flight replay required\"}}",
        hex(&id.source_revision),
        hex(&id.geometry_sha256),
        hex(&id.mapping_sha256),
        route.goal_id,
        route.clearance,
        points,
        route.length_units,
        route.expanded,
        route.stats.proxy_tests
    );
    Ok(())
}
fn main() {
    if let Err(e) = run() {
        eprintln!("atlas-route: {e}");
        process::exit(2)
    }
}
