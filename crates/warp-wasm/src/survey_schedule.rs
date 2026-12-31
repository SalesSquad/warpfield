//! Bounded survey computation lowering, not a simulator or approval route.
//! World Engine's exact reverse CSR index maps wait stages to their consumers;
//! SAMPO independently checks the integer work ledger. The existing original
//! and candidate resident engines still execute and verify every chosen step.
use crate::survey_dependency::{DependencyIndex, DependencyScratch};
use std::cell::RefCell;

const MAX_BATCHES: u32 = 16;
const MAX_ALTERNATIVES: usize = 8;
const MAX_TICKS: u32 = 1920;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Branch {
    pub delay: u32,
    pub shared_steps: u32,
    pub branch_steps: u32,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Schedule {
    pub horizon: u32,
    pub quantum: u32,
    pub branches: Vec<Branch>,
    pub dense_ticks: u32,
    pub actual_ticks: u32,
    pub reused_ticks: u32,
    pub shared_prefix_steps: u32,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    Shape,
    Budget,
    Accounting,
}
pub fn compile(horizon: u32, quantum: u32, mask: u32) -> Result<Schedule, Error> {
    if horizon == 0
        || horizon > MAX_TICKS
        || quantum == 0
        || quantum > 120
        || horizon % quantum != 0
    {
        return Err(Error::Shape);
    }
    let steps = horizon / quantum;
    if steps == 0 || steps > MAX_BATCHES || mask == 0 || mask >> steps != 0 {
        return Err(Error::Shape);
    }
    if mask.count_ones() as usize > MAX_ALTERNATIVES {
        return Err(Error::Budget);
    }
    let delays: Vec<u32> = (0..steps).filter(|i| mask & (1 << i) != 0).collect();
    // Row=alternative, column=pre-dispatch wait stage. Each branch reads
    // all earlier shared stages. No inferred independence of resident state.
    let mut ptr = vec![0usize];
    let mut refs = Vec::new();
    for &d in &delays {
        refs.extend((0..d).map(|v| v as usize));
        ptr.push(refs.len());
    }
    let graph = DependencyIndex::from_csr(steps as usize, &ptr, &refs).map_err(|_| Error::Shape)?;
    if graph.outputs() != delays.len() || graph.references() != refs.len() {
        return Err(Error::Accounting);
    }
    let mut scratch = DependencyScratch::default();
    let mut demand = Vec::new();
    for i in 0..steps as usize {
        let users = graph
            .affected(&[i], &mut scratch)
            .map_err(|_| Error::Shape)?;
        // A consumer is present exactly when its delay includes this stage.
        // The separate scalar predicate also guards the CSR lowering.
        if users.len() != delays.iter().filter(|&&d| d as usize > i).count()
            || users
                .iter()
                .any(|&b| delays.get(b).is_none_or(|&d| d as usize <= i))
        {
            return Err(Error::Accounting);
        }
        demand.push(users.len() as i32);
    }
    let mut previous = 0;
    let branches: Vec<_> = delays
        .iter()
        .map(|&d| {
            let branch = Branch {
                delay: d * quantum,
                shared_steps: d - previous,
                branch_steps: steps - d,
            };
            previous = d;
            branch
        })
        .collect();
    // Independent exact ledger: avoided work = demand minus one execution
    // of each demanded prefix stage. Check it against actual scheduled work.
    let weight = vec![quantum as i32; demand.len()];
    let unique: Vec<i32> = demand.iter().map(|&n| i32::from(n > 0)).collect();
    let dense_wait =
        sampo_math::integer::dot_i32(&demand, &weight).map_err(|_| Error::Accounting)?;
    let shared_wait =
        sampo_math::integer::dot_i32(&unique, &weight).map_err(|_| Error::Accounting)?;
    let dense_ticks = horizon
        .checked_mul(branches.len() as u32)
        .ok_or(Error::Budget)?;
    let actual_ticks = branches
        .iter()
        .try_fold(0u32, |acc, b| {
            acc.checked_add((b.shared_steps + b.branch_steps) * quantum)
        })
        .ok_or(Error::Budget)?;
    let reused_ticks = dense_ticks
        .checked_sub(actual_ticks)
        .ok_or(Error::Accounting)?;
    if dense_wait - shared_wait != i128::from(reused_ticks)
        || shared_wait != i128::from(previous * quantum)
    {
        return Err(Error::Accounting);
    }
    Ok(Schedule {
        horizon,
        quantum,
        branches,
        dense_ticks,
        actual_ticks,
        reused_ticks,
        shared_prefix_steps: previous,
    })
}
// Retain only the last successfully verified request on this thread. The
// schedule is pure in these three arguments; no physical state or owner data
// is cached. An invalid or changed request still takes the authoritative path.
type RequestKey = (u32, u32, u32);
// Explicit caller-owned cache for a bounded batch of independent integer
// schedules. The existing scalar ABI continues to use its last-request slot.
// Only verified successful results for the complete immutable input tuple are
// retained. Capacity is fixed; a new distinct key after saturation takes the
// authoritative compile path without allocation or eviction.
const SCHEDULE_MEMO_CAPACITY: usize = 32;

#[derive(Default)]
pub struct ScheduleMemo {
    plans: std::collections::BTreeMap<RequestKey, Schedule>,
    hits: usize,
    misses: usize,
}

impl ScheduleMemo {
    pub fn compile(&mut self, horizon: u32, quantum: u32, mask: u32) -> Result<Schedule, Error> {
        let key = (horizon, quantum, mask);
        if let Some(plan) = self.plans.get(&key) {
            self.hits += 1;
            return Ok(plan.clone());
        }
        self.misses += 1;
        let plan = compile(horizon, quantum, mask)?;
        if self.plans.len() < SCHEDULE_MEMO_CAPACITY {
            self.plans.insert(key, plan.clone());
        }
        Ok(plan)
    }

    pub fn stats(&self) -> (usize, usize, usize) {
        (self.hits, self.misses, self.plans.len())
    }
}
thread_local! {static SCHEDULE:RefCell<Option<(RequestKey, Schedule)>>=const{RefCell::new(None)};}
#[unsafe(no_mangle)]
pub extern "C" fn wf_survey_schedule_compile(horizon: u32, quantum: u32, mask: u32) -> i32 {
    SCHEDULE.with(|cell| {
        let mut slot = cell.borrow_mut();
        let key = (horizon, quantum, mask);
        if let Some((previous, plan)) = slot.as_ref() {
            if *previous == key {
                return plan.branches.len() as i32;
            }
        }
        *slot = compile(horizon, quantum, mask).ok().map(|plan| (key, plan));
        slot.as_ref()
            .map_or(0, |(_, plan)| plan.branches.len() as i32)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_survey_schedule_get(index: i32, field: i32) -> i32 {
    SCHEDULE.with(|cell| {
        let plan = cell.borrow();
        let Some((_, p)) = plan.as_ref() else {
            return -1;
        };
        if index == -1 {
            return match field {
                0 => p.horizon as i32,
                1 => p.quantum as i32,
                2 => p.dense_ticks as i32,
                3 => p.actual_ticks as i32,
                4 => p.reused_ticks as i32,
                5 => p.shared_prefix_steps as i32,
                _ => -1,
            };
        }
        let Ok(i) = usize::try_from(index) else {
            return -1;
        };
        let Some(b) = p.branches.get(i) else {
            return -1;
        };
        match field {
            0 => b.delay as i32,
            1 => b.shared_steps as i32,
            2 => b.branch_steps as i32,
            _ => -1,
        }
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn every_small_schedule_matches_independent_dense_accounting() {
        let mut tested = 0;
        for steps in 1..=12 {
            for mask in 1u32..(1 << steps) {
                if mask.count_ones() > 8 {
                    continue;
                }
                let p = compile(steps * 120, 120, mask).unwrap();
                let mut prev = 0;
                let mut ticks = 0;
                for b in &p.branches {
                    assert_eq!(prev + b.shared_steps * 120, b.delay);
                    assert_eq!(b.delay + b.branch_steps * 120, p.horizon);
                    assert!(mask & (1 << (b.delay / 120)) != 0);
                    prev = b.delay;
                    ticks += (b.shared_steps + b.branch_steps) * 120;
                }
                let saved = (0..steps)
                    .filter(|i| mask & (1 << i) != 0)
                    .map(|i| i * 120)
                    .sum::<u32>()
                    - prev;
                assert_eq!(p.actual_ticks, ticks);
                assert_eq!(p.dense_ticks, p.horizon * mask.count_ones());
                assert_eq!(p.reused_ticks, saved);
                tested += 1;
            }
        }
        println!("SURVEY_SCHEDULE_EXHAUSTIVE={tested}");
    }
    #[test]
    fn product_and_extended_routes() {
        let p = compile(480, 120, 7).unwrap();
        assert_eq!(
            (p.dense_ticks, p.actual_ticks, p.reused_ticks),
            (1440, 1320, 120)
        );
        let p = compile(480, 120, 15).unwrap();
        assert_eq!(
            (p.dense_ticks, p.actual_ticks, p.reused_ticks),
            (1920, 1560, 360)
        );
        let p = compile(480, 120, 4).unwrap();
        assert_eq!(p.reused_ticks, 0);
    }
    #[test]
    fn refusal_clears_previous_schedule() {
        assert_eq!(wf_survey_schedule_compile(480, 120, 7), 3);
        assert_eq!(wf_survey_schedule_get(-1, 4), 120);
        for (h, q, m) in [
            (0, 120, 7),
            (480, 0, 7),
            (480, 120, 0),
            (480, 120, 16),
            (481, 120, 1),
            (1920, 120, 511),
        ] {
            assert_eq!(wf_survey_schedule_compile(h, q, m), 0);
            assert_eq!(wf_survey_schedule_get(-1, 4), -1);
        }
    }
    #[test]
    fn cached_abi_matches_fresh_for_every_valid_mask_and_rejects_stale_requests() {
        let mut compared = 0;
        for steps in 1..=16 {
            for mask in 1u32..(1 << steps) {
                if mask.count_ones() > 8 {
                    continue;
                }
                let quantum = [1, 7, 120][(steps as usize + mask as usize) % 3];
                let horizon = steps * quantum;
                let fresh = compile(horizon, quantum, mask).unwrap();
                for _ in 0..2 {
                    assert_eq!(
                        wf_survey_schedule_compile(horizon, quantum, mask),
                        fresh.branches.len() as i32
                    );
                    for (field, expected) in [
                        fresh.horizon,
                        fresh.quantum,
                        fresh.dense_ticks,
                        fresh.actual_ticks,
                        fresh.reused_ticks,
                        fresh.shared_prefix_steps,
                    ]
                    .into_iter()
                    .enumerate()
                    {
                        assert_eq!(wf_survey_schedule_get(-1, field as i32), expected as i32);
                    }
                    for (index, branch) in fresh.branches.iter().enumerate() {
                        for (field, expected) in
                            [branch.delay, branch.shared_steps, branch.branch_steps]
                                .into_iter()
                                .enumerate()
                        {
                            assert_eq!(
                                wf_survey_schedule_get(index as i32, field as i32),
                                expected as i32
                            );
                        }
                    }
                    assert_eq!(wf_survey_schedule_get(fresh.branches.len() as i32, 0), -1);
                    compared += 1;
                }
                assert_eq!(wf_survey_schedule_compile(horizon, 0, mask), 0);
                assert_eq!(wf_survey_schedule_get(-1, 0), -1);
            }
        }
        println!("RESIDENT_ABI_COMPARISONS={compared}");
    }

    #[test]
    fn cache_is_thread_local_and_complete_key_is_required() {
        assert_eq!(wf_survey_schedule_compile(16, 1, 0x5555), 8);
        assert_eq!(wf_survey_schedule_get(-1, 4), 42);
        std::thread::spawn(|| {
            assert_eq!(wf_survey_schedule_get(-1, 0), -1);
            assert_eq!(wf_survey_schedule_compile(480, 120, 7), 3);
            assert_eq!(wf_survey_schedule_get(-1, 4), 120);
        })
        .join()
        .unwrap();
        assert_eq!(wf_survey_schedule_get(-1, 4), 42);
        assert_eq!(wf_survey_schedule_compile(32, 2, 0x5555), 8);
        assert_eq!(wf_survey_schedule_get(-1, 4), 84);
        assert_eq!(wf_survey_schedule_compile(32, 2, 1), 1);
        assert_eq!(wf_survey_schedule_get(-1, 4), 0);
        assert_eq!(wf_survey_schedule_compile(32, 4, 1), 1);
        assert_eq!(wf_survey_schedule_get(-1, 1), 4);
        assert_eq!(wf_survey_schedule_compile(0, 4, 1), 0);
        assert_eq!(wf_survey_schedule_get(-1, 1), -1);
    }
}

#[cfg(test)]
mod full_domain_replay_tests {
    use super::*;

    // Independent synthetic transition receiver: a changing state, not just
    // an arithmetic identity. This qualifies schedule execution accounting,
    // not Warpfield's physical simulator or recipient production behavior.
    fn advance(mut state: u64, tick: u32, quantum: u32, action: u32) -> u64 {
        state ^= (u64::from(tick) << 32) | u64::from(action);
        state = state.rotate_left(17).wrapping_mul(0x9e37_79b9_7f4a_7c15);
        state.wrapping_add(u64::from(quantum))
    }

    #[test]
    fn every_admitted_mask_replays_exactly_at_both_quantum_bounds() {
        let mut schedules = 0u64;
        let mut comparisons = 0u64;
        let mut dense_calls = 0u64;
        let mut fused_calls = 0u64;
        let mut rejected = 0u64;
        for steps in 1..=16u32 {
            for quantum in [1u32, 120] {
                for mask in 1u32..(1 << steps) {
                    if mask.count_ones() > 8 {
                        assert_eq!(compile(steps * quantum, quantum, mask), Err(Error::Budget));
                        rejected += 1;
                        continue;
                    }
                    let plan = compile(steps * quantum, quantum, mask).unwrap();
                    let initial = (u64::from(mask) << 32) | u64::from(steps);
                    let delays: Vec<_> = (0..steps).filter(|&d| mask & (1 << d) != 0).collect();
                    assert_eq!(plan.branches.len(), delays.len());
                    let mut prefix = initial;
                    let mut previous = 0;
                    let mut actual = 0u32;
                    for (branch, delay) in plan.branches.iter().zip(delays) {
                        assert_eq!(branch.delay, delay * quantum);
                        assert_eq!(previous + branch.shared_steps, delay);
                        let action = delay + 1;
                        let mut reference = initial;
                        for tick in 0..steps {
                            reference = advance(
                                reference,
                                tick,
                                quantum,
                                if tick < delay { 0 } else { action },
                            );
                        }
                        for tick in previous..delay {
                            prefix = advance(prefix, tick, quantum, 0);
                            actual += 1;
                        }
                        let mut candidate = prefix;
                        for tick in delay..delay + branch.branch_steps {
                            candidate = advance(candidate, tick, quantum, action);
                            actual += 1;
                        }
                        assert_eq!(
                            candidate, reference,
                            "steps={steps} q={quantum} mask={mask} delay={delay}"
                        );
                        previous = delay;
                        comparisons += 1;
                        dense_calls += u64::from(steps);
                    }
                    assert_eq!(actual * quantum, plan.actual_ticks);
                    assert_eq!(plan.dense_ticks - plan.actual_ticks, plan.reused_ticks);
                    fused_calls += u64::from(actual);
                    schedules += 1;
                }
            }
        }
        println!(
            "FULL_DOMAIN schedules={schedules} branch_comparisons={comparisons} dense_calls={dense_calls} fused_calls={fused_calls} overbudget_rejections={rejected}"
        );
        assert_eq!(schedules + rejected, 2 * ((1u64 << 17) - 2 - 16));
    }
}
