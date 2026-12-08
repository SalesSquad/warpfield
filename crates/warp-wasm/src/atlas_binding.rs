//! Source overlay for crates/warp-wasm/src/atlas_binding.rs.
//!
//! This file targets the Warpfield V6 APIs at the last verified continuation
//! 9603bfdf39af6c98be6e81f705afb5a6cc9b9e09. It does NOT implement alternate
//! flight physics. Compilation and actual authority qualification must be
//! performed in the owning checkout. The owning checkout is unavailable here.
#![forbid(unsafe_code)]

use crate::{goal_control, input_command};
use warp_atlas::{
    Atlas, Error as AtlasError, Identity, QueryStats, Route, TracePoint, TraceReport,
};
use warp_core::{Flight, FlightCommand, MAX_REPLAY_COMMANDS, Pose, predict_pose};

const MAX_WAYPOINTS: usize = 33;
const MAX_LEG_TICKS: usize = 750;
const MAX_CANDIDATE_TICKS: usize = 500_000;

#[derive(Debug)]
pub enum BindingError {
    Atlas(AtlasError),
    Core(warp_core::Error),
    StaleAuthority,
    InvalidContract,
    NoFeasibleController { waypoint: usize },
    CandidateBudget,
    Diverged,
}
impl From<AtlasError> for BindingError {
    fn from(value: AtlasError) -> Self {
        Self::Atlas(value)
    }
}
impl From<warp_core::Error> for BindingError {
    fn from(value: warp_core::Error) -> Self {
        Self::Core(value)
    }
}
#[derive(Debug, Clone, Copy)]
pub struct MissionContract {
    /// Checked pack identity; the caller must independently verify the full
    /// WFA1 byte SHA-256 against its trusted pack manifest before admission.
    pub atlas: Identity,
    pub start_digest: u64,
    pub clearance: i64,
    /// Same units as Warpfield's Pose.position. Keep this explicit.
    pub waypoint_tolerance: i64,
    pub max_arrival_speed: i64,
}
#[derive(Debug)]
pub struct CompiledAtlasMission {
    pub contract: MissionContract,
    pub route: Route,
    pub commands: Vec<FlightCommand>,
    pub start_tick: u64,
    pub end_tick: u64,
    pub expected_end_digest: u64,
    pub trace: TraceReport,
    pub selected_controllers: Vec<i32>,
    pub candidate_ticks: usize,
    pub pruned_controllers: usize,
    pub query_work: QueryStats,
}
fn sq_distance(a: [i64; 3], b: [i64; 3]) -> u128 {
    (0..3)
        .map(|i| {
            let v = i128::from(a[i]) - i128::from(b[i]);
            (v * v) as u128
        })
        .sum()
}
fn arrived(p: Pose, target: [i64; 3], c: &MissionContract) -> bool {
    sq_distance(p.position, target) <= (c.waypoint_tolerance as u128).pow(2)
        && sq_distance(p.velocity, [0; 3]) <= (c.max_arrival_speed as u128).pow(2)
}
fn validate(atlas: &Atlas, c: &MissionContract) -> Result<(), BindingError> {
    if atlas.identity() != c.atlas
        || !(0..=warp_atlas::MAX_CLEARANCE).contains(&c.clearance)
        || !(1..=2500).contains(&c.waypoint_tolerance)
        || !(0..=300).contains(&c.max_arrival_speed)
    {
        return Err(BindingError::InvalidContract);
    }
    Ok(())
}
// Every accepted acceleration has magnitude <= 1000 per axis. The goal
// controller requests a velocity of at most 8192 per axis; saturation at the
// position wall can only decrease the magnitude. Over r ticks the distance
// moved on an axis is bounded by both r*cap and r*|v|+1000*r*(r+1)/2.
// A necessary condition for reaching the arrival sphere is that every axis
// can reach its tolerance interval. No floating-point or learned bound.
fn cannot_arrive(p: Pose, target: [i64; 3], tolerance: i64, remaining: usize) -> bool {
    let r = remaining as i128;
    (0..3).any(|axis| {
        let v = i128::from(p.velocity[axis]).abs();
        let displacement = (r * v.max(8192)).min(r * v + 500 * r * (r + 1));
        (i128::from(target[axis]) - i128::from(p.position[axis])).abs()
            > displacement + i128::from(tolerance)
    })
}

/// Compile a named destination against the real V6 bounded controller family.
/// Each candidate is simulated with predict_pose/input_command and every tick
/// segment checked against declared static proxies. Only the chosen sequence is
/// replayed through a cloned full Flight authority. Greedy waypoint chaining
/// is intentionally bounded; a geometric route can fail to be flyable.
/// No implicit live mutation, no global time-optimality claim.
pub fn compile_atlas_mission(
    atlas: &Atlas,
    snapshot: &[u8],
    goal_id: &str,
    c: MissionContract,
) -> Result<CompiledAtlasMission, BindingError> {
    compile_mode(atlas, snapshot, goal_id, c, true)
}
fn compile_mode(
    atlas: &Atlas,
    snapshot: &[u8],
    goal_id: &str,
    c: MissionContract,
    prune: bool,
) -> Result<CompiledAtlasMission, BindingError> {
    validate(atlas, &c)?;
    let mut flight = Flight::restore(snapshot)?;
    if flight.digest() != c.start_digest {
        return Err(BindingError::StaleAuthority);
    }
    let start = flight.pose()?;
    let route = atlas.plan(start.position, goal_id, c.clearance)?;
    if route.waypoints.len() > MAX_WAYPOINTS {
        return Err(BindingError::CandidateBudget);
    }
    let mut trace = vec![TracePoint {
        tick: start.tick,
        position: start.position,
    }];
    let mut commands = Vec::new();
    let mut selected = Vec::new();
    let mut work = QueryStats::default();
    let mut candidate_ticks = 0;
    let mut pruned_controllers = 0;
    for (waypoint, target) in route.waypoints.iter().copied().enumerate().skip(1) {
        let origin = flight.pose()?;
        let mut best: Option<(i32, Vec<(FlightCommand, Pose)>)> = None;
        for index in 0..13 {
            let mut pose = origin;
            let mut seq = Vec::new();
            // Require at least one actual step to visit a distinct waypoint.
            let max = best
                .as_ref()
                .map_or(MAX_LEG_TICKS, |(_, s)| s.len().saturating_sub(1));
            for step in 0..max {
                // Check only periodically to avoid adding work to each tick.
                // Keep the original iteration order, strict ties, and full
                // reference path if the clock could overflow.
                if prune && best.is_some() && step % 8 == 0
                    && pose.tick.checked_add((max-step) as u64).is_some()
                    && cannot_arrive(pose, target, c.waypoint_tolerance, max-step)
                {
                    pruned_controllers += 1;
                    break;
                }
                candidate_ticks += 1;
                if candidate_ticks > MAX_CANDIDATE_TICKS {
                    return Err(BindingError::CandidateBudget);
                }
                let control =
                    goal_control(pose, target, index).ok_or(BindingError::InvalidContract)?;
                let cmd = input_command(
                    pose,
                    control.yaw,
                    control.pitch,
                    control.speed,
                    control.boost,
                );
                let next = predict_pose(pose, cmd)?;
                if atlas.collides(pose.position, next.position, c.clearance, &mut work)? {
                    break;
                }
                seq.push((cmd, next));
                pose = next;
                if arrived(pose, target, &c) {
                    best = Some((index, seq));
                    break;
                }
            }
        }
        let (index, seq) = best.ok_or(BindingError::NoFeasibleController { waypoint })?;
        if commands
            .len()
            .checked_add(seq.len())
            .is_none_or(|n| n > MAX_REPLAY_COMMANDS)
        {
            return Err(BindingError::CandidateBudget);
        }
        selected.push(index);
        for (command, predicted) in seq {
            let actual = flight.apply(command)?.after;
            if actual != predicted {
                return Err(BindingError::Diverged);
            }
            commands.push(command);
            trace.push(TracePoint {
                tick: actual.tick,
                position: actual.position,
            });
        }
    }
    let end = flight.pose()?;
    if !arrived(
        end,
        *route
            .waypoints
            .last()
            .ok_or(BindingError::InvalidContract)?,
        &c,
    ) {
        return Err(BindingError::NoFeasibleController {
            waypoint: route.waypoints.len() - 1,
        });
    }
    let report = atlas.verify_trace(&route, &trace, c.waypoint_tolerance)?;
    let result = CompiledAtlasMission {
        contract: c,
        route,
        commands,
        start_tick: start.tick,
        end_tick: end.tick,
        expected_end_digest: flight.digest(),
        trace: report,
        selected_controllers: selected,
        candidate_ticks,
        pruned_controllers,
        query_work: work,
    };
    verify_atlas_mission(atlas, snapshot, &result)?;
    Ok(result)
}
/// Independent full ECS replay from the original source snapshot. Do not rely
/// on the sampled preview polyline or on caller-provided trace positions.
pub fn verify_atlas_mission(
    atlas: &Atlas,
    snapshot: &[u8],
    mission: &CompiledAtlasMission,
) -> Result<TraceReport, BindingError> {
    validate(atlas, &mission.contract)?;
    if mission.commands.len() > MAX_REPLAY_COMMANDS
        || mission.route.clearance != mission.contract.clearance
    {
        return Err(BindingError::InvalidContract);
    }
    let mut flight = Flight::restore(snapshot)?;
    let start = flight.pose()?;
    if flight.digest() != mission.contract.start_digest || start.tick != mission.start_tick {
        return Err(BindingError::StaleAuthority);
    }
    let mut trace = vec![TracePoint {
        tick: start.tick,
        position: start.position,
    }];
    for &command in &mission.commands {
        let p = flight.apply(command)?.after;
        trace.push(TracePoint {
            tick: p.tick,
            position: p.position,
        });
    }
    let end = flight.pose()?;
    if end.tick != mission.end_tick
        || flight.digest() != mission.expected_end_digest
        || !arrived(
            end,
            *mission
                .route
                .waypoints
                .last()
                .ok_or(BindingError::InvalidContract)?,
            &mission.contract,
        )
    {
        return Err(BindingError::Diverged);
    }
    let checked =
        atlas.verify_trace(&mission.route, &trace, mission.contract.waypoint_tolerance)?;
    if checked != mission.trace {
        return Err(BindingError::Diverged);
    }
    Ok(checked)
}

#[cfg(test)]
mod pruning_tests {
    use super::*;
    use std::time::Instant;
    #[test]
    fn actual_atlas_exact_controller_parity_and_work() {
        let a=Atlas::from_bytes(include_bytes!("../../../public/living-atlas/world.wfa")).unwrap();
        let f=Flight::new().unwrap();
        let c=MissionContract{atlas:a.identity(),start_digest:f.digest(),clearance:1024,waypoint_tolerance:2500,max_arrival_speed:300};
        let snapshot=f.snapshot();
        let mut old_ticks=0;
        let mut new_ticks=0;
        let mut pruned=0;
        let mut accepted=0;
        for d in a.destinations() {
            let old=compile_mode(&a,&snapshot,&d.id,c,false);
            let new=compile_mode(&a,&snapshot,&d.id,c,true);
            match (old,new) {
                (Ok(o),Ok(n))=>{
                    assert_eq!(o.commands,n.commands);
                    assert_eq!(o.expected_end_digest,n.expected_end_digest);
                    assert_eq!(o.selected_controllers,n.selected_controllers);
                    assert_eq!(o.trace,n.trace);
                    old_ticks+=o.candidate_ticks;
                    new_ticks+=n.candidate_ticks;
                    pruned+=n.pruned_controllers;
                    accepted+=1;
                }
                (Err(o),Err(n))=>assert_eq!(format!("{o:?}"),format!("{n:?}")),
                (o,n)=>panic!("different result for {}: {o:?} {n:?}",d.id)
            }
        }
        assert!(accepted>0);
        assert!(new_ticks<=old_ticks);
        let mut timings=[Vec::new(),Vec::new()];
        for trial in 0..8 {
            for mode in [trial%2,1-trial%2] {
                let t=Instant::now();
                for d in a.destinations() {
                    let result=compile_mode(&a,&snapshot,&d.id,c,mode==1);
                    let _ = std::hint::black_box(result);
                }
                timings[mode].push(t.elapsed().as_secs_f64()*1000.);
            }
        }
        println!("ATLAS_PRUNE accepted={accepted} old_ticks={old_ticks} new_ticks={new_ticks} pruned={pruned} timings_ms={timings:?}");
    }
}
