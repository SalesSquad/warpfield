#![forbid(unsafe_code)]
//! Bounded counterfactual flight compiler, research-only. No live actuator.
use std::collections::{BTreeMap, BTreeSet};
use warp_atlas::{Atlas, Identity, QueryStats};
use warp_core::{Flight, FlightCommand, Pose, Replay, predict_pose};
#[path = "../../semantic-proof-20261208/semantic.rs"]
pub mod semantic;
pub const HORIZON: usize = 8;
pub const CANDIDATES: usize = 27;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Intent(pub [u8; 4]);
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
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
    pub distinct_forecasts: usize,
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
// Physics and static-proxy checks are invariant to command_id; the
// candidate programs have identical tick, yaw, pitch and boost schedules.
type MotionSignature = [[i32; 3]; HORIZON];
fn signature(start: Pose, intent: Intent, id: usize) -> MotionSignature {
    std::array::from_fn(|step| command(start, intent, id, step).acceleration)
}
pub fn compile(
    initial: &Flight,
    atlas: &Atlas,
    intent: Intent,
    policy: Policy,
) -> Result<Certificate, Refusal> {
    compile_ordered(initial, atlas, intent, policy, None)
}
fn compile_ordered(
    initial: &Flight,
    atlas: &Atlas,
    intent: Intent,
    policy: Policy,
    first: Option<usize>,
) -> Result<Certificate, Refusal> {
    if first.is_some_and(|id| id >= CANDIDATES) {
        return Err(Refusal::Invalid);
    }
    let start = initial_check(initial, atlas, intent, policy)?;
    let mut stats = QueryStats::default();
    let mut outcomes = vec![Outcome::Physics; CANDIDATES];
    let mut chosen: Option<(Cost, Vec<FlightCommand>, Vec<Pose>)> = None;
    // Local to this exact initial state, immutable atlas and policy. Never
    // reuse across different states or geometry, even with identical IDs.
    let mut cache: BTreeMap<MotionSignature, Trial> = BTreeMap::new();
    let order = first
        .into_iter()
        .chain((0..CANDIDATES).filter(|id| Some(*id) != first));
    for id in order {
        let key = signature(start, intent, id);
        let (o, c, p) = if let Some((old, commands, poses)) = cache.get(&key) {
            let mut outcome = old.clone();
            if let Outcome::Feasible(cost) = &mut outcome {
                cost.id = id;
            }
            let cs = (0..commands.len())
                .map(|step| command(start, intent, id, step))
                .collect();
            (outcome, cs, poses.clone())
        } else {
            let trial = forecast(start, atlas, intent, policy, id, &mut stats)?;
            cache.insert(key, trial.clone());
            trial
        };
        if let Outcome::Feasible(cost) = o {
            if chosen.as_ref().is_none_or(|v| cost < v.0) {
                chosen = Some((cost, c, p));
            }
        }
        outcomes[id] = o;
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
        distinct_forecasts: cache.len(),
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
    let signatures: BTreeSet<_> = (0..CANDIDATES)
        .map(|id| signature(start, cert.intent, id))
        .collect();
    if cert.distinct_forecasts != signatures.len()
        || cert.outcomes.len() != CANDIDATES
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

/// Independently validate a negative decision, including every candidate when
/// the initial position is clear. No actuation or optimizer grant.
pub fn audit_refusal(
    initial: &Flight,
    atlas: &Atlas,
    intent: Intent,
    policy: Policy,
    reason: Refusal,
) -> Result<Vec<Outcome>, Refusal> {
    validate(intent, policy)?;
    let start = initial.pose().map_err(|_| Refusal::Invalid)?;
    if start.tick.checked_add(HORIZON as u64).is_none() {
        return Err(Refusal::Invalid);
    }
    let mut stats = QueryStats::default();
    let blocked = collide(
        atlas,
        start.position,
        start.position,
        policy,
        true,
        &mut stats,
    )?;
    if blocked {
        return if reason == Refusal::Blocked {
            Ok(Vec::new())
        } else {
            Err(Refusal::Verification)
        };
    }
    if reason != Refusal::NoFeasible {
        return Err(Refusal::Verification);
    }
    let mut outcomes = Vec::new();
    for id in 0..CANDIDATES {
        outcomes.push(independent(initial, atlas, intent, policy, id, &mut stats)?.0);
    }
    if best(&outcomes).is_some() {
        return Err(Refusal::Verification);
    }
    Ok(outcomes)
}

/// Verified feedback is bound to the same immutable Atlas instance, exact
/// initial velocity, world-space intent and caller policy. Context excludes
/// mood/style because V1 motion explicitly does not consume them.
type Context = ([u8; 2], [i64; 3], Policy);
fn context(f: &Flight, i: Intent, p: Policy) -> Result<Context, Refusal> {
    validate(i, p)?;
    Ok((
        [i.0[0], i.0[1]],
        f.pose().map_err(|_| Refusal::Invalid)?.velocity,
        p,
    ))
}
#[derive(Clone, Debug)]
struct Cohort {
    n: usize,
    feasible: [usize; CANDIDATES],
    error: [u128; CANDIDATES],
    effort: [u128; CANDIDATES],
}
impl Default for Cohort {
    fn default() -> Self {
        Self {
            n: 0,
            feasible: [0; CANDIDATES],
            error: [0; CANDIDATES],
            effort: [0; CANDIDATES],
        }
    }
}
pub struct HintTrainer<'a> {
    atlas: &'a Atlas,
    seen: BTreeSet<(Vec<u8>, [u8; 2], Policy)>,
    cohorts: BTreeMap<Context, Cohort>,
}
pub struct FrozenHints<'a> {
    atlas: &'a Atlas,
    hints: BTreeMap<Context, usize>,
}
impl<'a> HintTrainer<'a> {
    pub fn new(atlas: &'a Atlas) -> Self {
        Self {
            atlas,
            seen: BTreeSet::new(),
            cohorts: BTreeMap::new(),
        }
    }
    pub fn observe(&mut self, initial: &Flight, cert: &Certificate) -> Result<(), Refusal> {
        let ctx = context(initial, cert.intent, cert.policy)?;
        let key = (initial.snapshot(), ctx.0, cert.policy);
        if self.seen.len() >= 4096 || self.seen.contains(&key) {
            return Err(Refusal::Invalid);
        }
        verify(initial, self.atlas, cert)?;
        let cohort = self.cohorts.entry(ctx).or_default();
        cohort.n += 1;
        for (id, o) in cert.outcomes.iter().enumerate() {
            if let Outcome::Feasible(cost) = o {
                cohort.feasible[id] += 1;
                cohort.error[id] += cost.terminal_error;
                cohort.effort[id] += u128::from(cost.effort);
            }
        }
        self.seen.insert(key);
        Ok(())
    }
    pub fn freeze(self) -> FrozenHints<'a> {
        let hints = self
            .cohorts
            .into_iter()
            .filter_map(|(ctx, c)| {
                if c.n < 4 {
                    return None;
                }
                let best = (0..CANDIDATES)
                    .filter(|&id| c.feasible[id] == c.n)
                    .min_by_key(|&id| (c.error[id], c.effort[id], id))?;
                Some((ctx, best))
            })
            .collect();
        FrozenHints {
            atlas: self.atlas,
            hints,
        }
    }
}
impl FrozenHints<'_> {
    pub fn contexts(&self) -> usize {
        self.hints.len()
    }
    pub fn preferred(
        &self,
        initial: &Flight,
        intent: Intent,
        policy: Policy,
    ) -> Result<Option<usize>, Refusal> {
        Ok(self.hints.get(&context(initial, intent, policy)?).copied())
    }
    pub fn compile(
        &self,
        initial: &Flight,
        intent: Intent,
        policy: Policy,
    ) -> Result<Certificate, Refusal> {
        compile_ordered(
            initial,
            self.atlas,
            intent,
            policy,
            self.preferred(initial, intent, policy)?,
        )
    }
}

pub mod symbolic;
