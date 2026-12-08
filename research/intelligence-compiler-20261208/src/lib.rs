#![forbid(unsafe_code)]
//! Bounded counterfactual flight compiler, research-only. No live actuator.
use warp_atlas::{Atlas, Identity, QueryStats};
use warp_core::{Flight, FlightCommand, Pose, Replay, predict_pose};
#[path = "../../semantic-proof-20261208/semantic.rs"]
pub mod semantic;
pub const HORIZON: usize = 8;
pub const CANDIDATES: usize = 27;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Intent(pub [u8; 4]);
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Policy {
    pub clearance: i64,
    pub max_error: i64,
    pub max_terminal_speed: i64,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    Invalid,
    Blocked,
    NoFeasible,
    Verification,
    Stale,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Cost {
    pub terminal_error: u128,
    pub effort: u64,
    pub id: usize,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome {
    Feasible(Cost),
    Collision(u64),
    Terminal,
    Physics,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Certificate {
    pub initial: Vec<u8>,
    pub atlas: Identity,
    pub intent: Intent,
    pub policy: Policy,
    pub outcomes: Vec<Outcome>,
    pub winner: usize,
    pub commands: Vec<FlightCommand>,
    pub poses: Vec<Pose>,
    pub replay: Vec<u8>,
    pub final_digest: u64,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SandboxReceipt {
    pub final_pose: Pose,
    pub final_digest: u64,
    pub regret_vs_nominal: Option<u128>,
    pub rejected: usize,
}
fn validate(intent: Intent, p: Policy) -> Result<(), Refusal> {
    if intent.0.iter().any(|&v| v > 2)
        || !(0..=1024).contains(&p.clearance)
        || !(0..=128).contains(&p.max_error)
        || !(0..=16).contains(&p.max_terminal_speed)
    {
        return Err(Refusal::Invalid);
    }
    Ok(())
}
fn goal(start: Pose, intent: Intent) -> [i64; 3] {
    [
        start.position[0] + (i64::from(intent.0[0]) - 1) * 256,
        start.position[1] + (i64::from(intent.0[1]) - 1) * 256,
        start.position[2],
    ]
}
fn command(start: Pose, intent: Intent, id: usize, step: usize) -> FlightCommand {
    let gx = [8, 16, 24][id % 3];
    let gy = [8, 16, 24][(id / 3) % 3];
    let shape = id / 9;
    let factor = match shape {
        0 => {
            if step < 4 {
                1
            } else {
                -1
            }
        }
        1 => [0, 1, 1, 1, -1, -1, -1, 0][step],
        _ => [1, 2, 1, 0, 0, -1, -2, -1][step],
    };
    FlightCommand {
        command_id: ((start.tick as u128) << 64) | ((id as u128) << 16) | (step as u128 + 1),
        expected_tick: start.tick + step as u64,
        acceleration: [
            (i32::from(intent.0[0]) - 1) * gx * factor,
            (i32::from(intent.0[1]) - 1) * gy * factor,
            0,
        ],
        yaw_delta: 0,
        pitch_delta: 0,
        boost: false,
    }
}
fn terminal(p: Pose, target: [i64; 3], policy: Policy, id: usize, effort: u64) -> Outcome {
    let delta: [i64; 3] = std::array::from_fn(|i| p.position[i] - target[i]);
    if delta.iter().any(|x| x.abs() > policy.max_error)
        || p.velocity
            .iter()
            .any(|x| x.abs() > policy.max_terminal_speed)
    {
        return Outcome::Terminal;
    }
    Outcome::Feasible(Cost {
        terminal_error: delta
            .iter()
            .map(|&x| (i128::from(x) * i128::from(x)) as u128)
            .sum(),
        effort,
        id,
    })
}
fn effort(c: FlightCommand) -> u64 {
    c.acceleration
        .iter()
        .map(|&x| u64::from(x.unsigned_abs()))
        .sum()
}
fn collide(
    atlas: &Atlas,
    a: [i64; 3],
    b: [i64; 3],
    policy: Policy,
    linear: bool,
    stats: &mut QueryStats,
) -> Result<bool, Refusal> {
    let value = if linear {
        atlas.collides_linear(a, b, policy.clearance, stats)
    } else {
        atlas.collides(a, b, policy.clearance, stats)
    }
    .map_err(|_| Refusal::Verification)?;
    stats.check_budget().map_err(|_| Refusal::Verification)?;
    Ok(value)
}
fn initial_check(
    initial: &Flight,
    atlas: &Atlas,
    intent: Intent,
    policy: Policy,
) -> Result<Pose, Refusal> {
    validate(intent, policy)?;
    let start = initial.pose().map_err(|_| Refusal::Invalid)?;
    if start.tick.checked_add(HORIZON as u64).is_none() {
        return Err(Refusal::Invalid);
    }
    if collide(
        atlas,
        start.position,
        start.position,
        policy,
        false,
        &mut QueryStats::default(),
    )? {
        return Err(Refusal::Blocked);
    }
    Ok(start)
}
type Trial = (Outcome, Vec<FlightCommand>, Vec<Pose>);
fn forecast(
    start: Pose,
    atlas: &Atlas,
    intent: Intent,
    policy: Policy,
    id: usize,
    stats: &mut QueryStats,
) -> Result<Trial, Refusal> {
    let mut p = start;
    let mut commands = Vec::new();
    let mut poses = vec![start];
    let mut e = 0;
    for step in 0..HORIZON {
        let c = command(start, intent, id, step);
        let Ok(next) = predict_pose(p, c) else {
            return Ok((Outcome::Physics, commands, poses));
        };
        if collide(atlas, p.position, next.position, policy, false, stats)? {
            return Ok((Outcome::Collision(next.tick), commands, poses));
        }
        e += effort(c);
        commands.push(c);
        poses.push(next);
        p = next;
    }
    Ok((
        terminal(p, goal(start, intent), policy, id, e),
        commands,
        poses,
    ))
}
fn independent(
    initial: &Flight,
    atlas: &Atlas,
    intent: Intent,
    policy: Policy,
    id: usize,
    stats: &mut QueryStats,
) -> Result<Trial, Refusal> {
    let mut f = Flight::restore(&initial.snapshot()).map_err(|_| Refusal::Verification)?;
    let start = f.pose().map_err(|_| Refusal::Verification)?;
    let mut commands = Vec::new();
    let mut poses = vec![start];
    let mut e = 0;
    for step in 0..HORIZON {
        let c = command(start, intent, id, step);
        let Ok(r) = f.apply(c) else {
            return Ok((Outcome::Physics, commands, poses));
        };
        if collide(
            atlas,
            r.before.position,
            r.after.position,
            policy,
            true,
            stats,
        )? {
            return Ok((Outcome::Collision(r.after.tick), commands, poses));
        }
        commands.push(c);
        poses.push(r.after);
        e += effort(c);
    }
    let p = f.pose().map_err(|_| Refusal::Verification)?;
    Ok((
        terminal(p, goal(start, intent), policy, id, e),
        commands,
        poses,
    ))
}
fn best(outcomes: &[Outcome]) -> Option<Cost> {
    outcomes
        .iter()
        .filter_map(|x| {
            if let Outcome::Feasible(c) = x {
                Some(*c)
            } else {
                None
            }
        })
        .min()
}
pub fn compile(
    initial: &Flight,
    atlas: &Atlas,
    intent: Intent,
    policy: Policy,
) -> Result<Certificate, Refusal> {
    let start = initial_check(initial, atlas, intent, policy)?;
    let mut stats = QueryStats::default();
    let mut outcomes = Vec::new();
    let mut chosen: Option<(Cost, Vec<FlightCommand>, Vec<Pose>)> = None;
    for id in 0..CANDIDATES {
        let (o, c, p) = forecast(start, atlas, intent, policy, id, &mut stats)?;
        if let Outcome::Feasible(cost) = o {
            if chosen.as_ref().is_none_or(|v| cost < v.0) {
                chosen = Some((cost, c, p));
            }
        }
        outcomes.push(o);
    }
    let (cost, commands, poses) = chosen.ok_or(Refusal::NoFeasible)?;
    let replay = Replay::record(initial, &commands).map_err(|_| Refusal::Verification)?;
    let final_digest = replay.expected_digest();
    Ok(Certificate {
        initial: initial.snapshot(),
        atlas: atlas.identity(),
        intent,
        policy,
        outcomes,
        winner: cost.id,
        commands,
        poses,
        replay: replay.encode(),
        final_digest,
    })
}
/// Independently replay all candidate commands through the actual ECS plus
/// linear static-proxy checks. Verify rank, exact selected trajectory and replay.
pub fn verify(initial: &Flight, atlas: &Atlas, cert: &Certificate) -> Result<(), Refusal> {
    let start = initial_check(initial, atlas, cert.intent, cert.policy)?;
    if cert.initial != initial.snapshot() || cert.atlas != atlas.identity() {
        return Err(Refusal::Stale);
    }
    if cert.outcomes.len() != CANDIDATES
        || cert.winner >= CANDIDATES
        || cert.commands.len() != HORIZON
        || cert.poses.len() != HORIZON + 1
    {
        return Err(Refusal::Verification);
    }
    let mut stats = QueryStats::default();
    if collide(
        atlas,
        start.position,
        start.position,
        cert.policy,
        true,
        &mut stats,
    )? {
        return Err(Refusal::Blocked);
    }
    let mut outcomes = Vec::new();
    for id in 0..CANDIDATES {
        let (o, c, p) = independent(initial, atlas, cert.intent, cert.policy, id, &mut stats)?;
        if id == cert.winner && (c != cert.commands || p != cert.poses) {
            return Err(Refusal::Verification);
        }
        outcomes.push(o);
    }
    if outcomes != cert.outcomes || best(&outcomes).map(|c| c.id) != Some(cert.winner) {
        return Err(Refusal::Verification);
    }
    let expected = Replay::record(initial, &cert.commands).map_err(|_| Refusal::Verification)?;
    if expected.encode() != cert.replay || expected.expected_digest() != cert.final_digest {
        return Err(Refusal::Verification);
    }
    let r = Replay::decode(&cert.replay)
        .and_then(|r| r.verify())
        .map_err(|_| Refusal::Verification)?;
    if r.final_pose != *cert.poses.last().ok_or(Refusal::Verification)?
        || r.digest != cert.final_digest
        || r.command_count != HORIZON
    {
        return Err(Refusal::Verification);
    }
    Ok(())
}
/// Simulated execution on a private restored world only. Caller policy and
/// typed intent must match independently approved values; no production grant.
pub fn execute_sandbox(
    initial: &Flight,
    atlas: &Atlas,
    approved: Intent,
    policy: Policy,
    cert: &Certificate,
) -> Result<SandboxReceipt, Refusal> {
    if cert.intent != approved || cert.policy != policy {
        return Err(Refusal::Verification);
    }
    verify(initial, atlas, cert)?;
    let mut f = Flight::restore(&initial.snapshot()).map_err(|_| Refusal::Verification)?;
    for &c in &cert.commands {
        f.apply(c).map_err(|_| Refusal::Verification)?;
    }
    if f.digest() != cert.final_digest || f.pose().ok() != cert.poses.last().copied() {
        return Err(Refusal::Verification);
    }
    let cost = best(&cert.outcomes).ok_or(Refusal::Verification)?;
    let regret = match cert.outcomes[0] {
        Outcome::Feasible(c) => Some(c.terminal_error - cost.terminal_error),
        _ => None,
    };
    Ok(SandboxReceipt {
        final_pose: f.pose().map_err(|_| Refusal::Verification)?,
        final_digest: f.digest(),
        regret_vs_nominal: regret,
        rejected: cert
            .outcomes
            .iter()
            .filter(|x| !matches!(x, Outcome::Feasible(_)))
            .count(),
    })
}
pub fn from_semantic(
    compiler: &semantic::Compiler,
    text: &str,
    proof: &semantic::Certificate,
) -> Result<Intent, Refusal> {
    if !compiler.verify(text, proof) {
        return Err(Refusal::Verification);
    }
    Ok(Intent(proof.targets))
}
