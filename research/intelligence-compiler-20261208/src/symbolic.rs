//! Exact rank certificate for the existing bounded eight-tick flight family.
//! No actuation, approximate pruning, or general route optimality claim.
use super::*;
use warp_core::{POSITION_LIMIT, SPEED_LIMIT};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Optimality {
    pub initial: Vec<u8>,
    pub atlas: Identity,
    pub intent: Intent,
    pub policy: Policy,
    pub winner: Cost,
    pub collisions: Vec<(usize, u64)>,
    pub commands: Vec<FlightCommand>,
    pub poses: Vec<Pose>,
    pub replay: Vec<u8>,
    pub final_digest: u64,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Decision {
    Symbolic(Optimality),
    Full(Certificate),
}
impl Decision {
    pub fn winner(&self) -> usize {
        match self {
            Self::Symbolic(c) => c.winner.id,
            Self::Full(c) => c.winner,
        }
    }
    pub fn digest(&self) -> u64 {
        match self {
            Self::Symbolic(c) => c.final_digest,
            Self::Full(c) => c.final_digest,
        }
    }
}
// The largest scheduled acceleration is 48. A conservative envelope proves
// no speed or position clamp is reachable for ANY of the 27 schedules.
fn domain(p: Pose) -> bool {
    (0..3).all(|axis| {
        let v = i128::from(p.velocity[axis]).abs() + 48 * HORIZON as i128;
        v <= i128::from(SPEED_LIMIT)
            && i128::from(p.position[axis]).abs() + v * HORIZON as i128
                <= i128::from(POSITION_LIMIT)
    })
}
fn rank(p: Pose, intent: Intent, policy: Policy, oracle: bool) -> Vec<Cost> {
    let target = goal(p, intent);
    let mut ranked = Vec::new();
    for id in 0..CANDIDATES {
        let mut end = p;
        let e;
        if oracle {
            // Derive exact displacement and impulse independently from the
            // actual command generator, not the specialized coefficients.
            let mut weighted = [0i64; 3];
            let mut impulse = [0i64; 3];
            let mut energy = 0;
            for step in 0..HORIZON {
                let c = command(p, intent, id, step);
                energy += effort(c);
                for k in 0..3 {
                    let a = i64::from(c.acceleration[k]);
                    weighted[k] += a * (HORIZON - step) as i64;
                    impulse[k] += a;
                }
            }
            for k in 0..3 {
                end.position[k] += HORIZON as i64 * p.velocity[k] + weighted[k];
                end.velocity[k] += impulse[k];
            }
            e = energy;
        } else {
            // Closed form of the three schedules in command(): zero impulse,
            // displacement factors 16, 9, 20; L1 factors 8, 6, 8.
            let g = [
                (i64::from(intent.0[0]) - 1) * [8, 16, 24][id % 3],
                (i64::from(intent.0[1]) - 1) * [8, 16, 24][(id / 3) % 3],
                0,
            ];
            for k in 0..3 {
                end.position[k] += HORIZON as i64 * p.velocity[k] + g[k] * [16, 9, 20][id / 9];
            }
            e = g.iter().map(|x| x.unsigned_abs()).sum::<u64>() * [8, 6, 8][id / 9];
        }
        if let Outcome::Feasible(cost) = terminal(end, target, policy, id, e) {
            ranked.push(cost);
        }
    }
    ranked.sort_unstable();
    ranked
}
pub fn compile_optimal(
    initial: &Flight,
    atlas: &Atlas,
    intent: Intent,
    policy: Policy,
) -> Result<Decision, Refusal> {
    let start = initial_check(initial, atlas, intent, policy)?;
    if !domain(start) {
        return compile(initial, atlas, intent, policy).map(Decision::Full);
    }
    let mut collisions = Vec::new();
    let mut stats = QueryStats::default();
    for cost in rank(start, intent, policy, false) {
        let (outcome, commands, poses) =
            forecast(start, atlas, intent, policy, cost.id, &mut stats)?;
        match outcome {
            Outcome::Collision(t) => collisions.push((cost.id, t)),
            Outcome::Feasible(c) if c == cost => {
                let replay =
                    Replay::record(initial, &commands).map_err(|_| Refusal::Verification)?;
                return Ok(Decision::Symbolic(Optimality {
                    initial: initial.snapshot(),
                    atlas: atlas.identity(),
                    intent,
                    policy,
                    winner: cost,
                    collisions,
                    commands,
                    poses,
                    replay: replay.encode(),
                    final_digest: replay.expected_digest(),
                }));
            }
            _ => return Err(Refusal::Verification),
        }
    }
    Err(Refusal::NoFeasible)
}
/// Independently derive the rank from actual commands, replay all superior
/// feasible-by-terminal candidates until their collisions, and the winner.
/// Lower-ranked and terminal-infeasible alternatives cannot beat the winner.
pub fn verify_optimal(
    initial: &Flight,
    atlas: &Atlas,
    intent: Intent,
    policy: Policy,
    decision: &Decision,
) -> Result<(), Refusal> {
    let c = match decision {
        Decision::Full(c) => {
            if c.intent != intent || c.policy != policy {
                return Err(Refusal::Verification);
            }
            return verify(initial, atlas, c);
        }
        Decision::Symbolic(c) => c,
    };
    validate(intent, policy)?;
    if c.intent != intent
        || c.policy != policy
        || c.initial != initial.snapshot()
        || c.atlas != atlas.identity()
    {
        return Err(Refusal::Stale);
    }
    let start = initial.pose().map_err(|_| Refusal::Invalid)?;
    if !domain(start) || start.tick.checked_add(HORIZON as u64).is_none() {
        return Err(Refusal::Verification);
    }
    let mut stats = QueryStats::default();
    if collide(
        atlas,
        start.position,
        start.position,
        policy,
        true,
        &mut stats,
    )? {
        return Err(Refusal::Blocked);
    }
    let ranked = rank(start, intent, policy, true);
    let pos = ranked
        .iter()
        .position(|v| *v == c.winner)
        .ok_or(Refusal::Verification)?;
    if c.collisions.len() != pos {
        return Err(Refusal::Verification);
    }
    for (cost, claimed) in ranked[..pos].iter().zip(&c.collisions) {
        let (outcome, _, _) = independent(initial, atlas, intent, policy, cost.id, &mut stats)?;
        if claimed.0 != cost.id || outcome != Outcome::Collision(claimed.1) {
            return Err(Refusal::Verification);
        }
    }
    let (outcome, commands, poses) =
        independent(initial, atlas, intent, policy, c.winner.id, &mut stats)?;
    if outcome != Outcome::Feasible(c.winner) || commands != c.commands || poses != c.poses {
        return Err(Refusal::Verification);
    }
    let expected = Replay::record(initial, &commands).map_err(|_| Refusal::Verification)?;
    if expected.encode() != c.replay || expected.expected_digest() != c.final_digest {
        return Err(Refusal::Verification);
    }
    let r = Replay::decode(&c.replay)
        .and_then(|r| r.verify())
        .map_err(|_| Refusal::Verification)?;
    if Some(&r.final_pose) != poses.last()
        || r.digest != c.final_digest
        || r.command_count != HORIZON
    {
        return Err(Refusal::Verification);
    }
    Ok(())
}
