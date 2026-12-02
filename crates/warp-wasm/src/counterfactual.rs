//! Bounded exact-pose speculation using the *same* numerical transition as Flight::apply.
use super::{FLIGHT, MAX_TARGET, MAX_TURN, input_command};
use std::cell::RefCell;
use warp_core::{Flight, POSITION_LIMIT, Pose, predict_pose};
const CAP: i32 = 750;
const VARIANTS: i32 = 13;
const TAU: f64 = std::f64::consts::TAU;
#[derive(Clone, Copy, Debug)]
pub struct Control {
    pub yaw: i32,
    pub pitch: i32,
    pub speed: i32,
    pub boost: bool,
}
impl Control {
    pub(crate) fn new(yaw: i32, pitch: i32, speed: i32, boost: i32) -> Option<Self> {
        if !(-MAX_TURN..=MAX_TURN).contains(&yaw)
            || !(-MAX_TURN..=MAX_TURN).contains(&pitch)
            || !(0..=MAX_TARGET).contains(&speed)
            || !(0..=1).contains(&boost)
        {
            return None;
        }
        Some(Self {
            yaw,
            pitch,
            speed,
            boost: boost != 0,
        })
    }
    pub(crate) fn advance(self, p: Pose) -> Option<Pose> {
        predict_pose(
            p,
            input_command(p, self.yaw, self.pitch, self.speed, self.boost),
        )
        .ok()
    }
}
thread_local! {
    static PREVIEW: RefCell<Option<Pose>> = const {RefCell::new(None)};
    static MACRO_STATS: RefCell<[u64;2]> = const {RefCell::new([0;2])};
    static FORK: RefCell<Option<Flight>> = const {RefCell::new(None)};
    static PLAN: RefCell<Option<GoalPlan>> = const {RefCell::new(None)};
}
pub(crate) fn live_pose() -> Option<Pose> {
    FLIGHT.with(|f| f.borrow().as_ref()?.pose().ok())
}
pub(crate) fn field(p: Pose, f: i32) -> i64 {
    match f {
        0 => p.tick as i64,
        1..=3 => p.position[(f - 1) as usize],
        4..=6 => p.velocity[(f - 4) as usize],
        7 => p.heading as i64,
        8 => p.pitch as i64,
        9 => i64::from(p.boost),
        _ => -1,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_preview_begin() -> i32 {
    MACRO_STATS.with(|r| *r.borrow_mut() = [0; 2]);
    PREVIEW.with(|r| {
        *r.borrow_mut() = live_pose();
        i32::from(r.borrow().is_some())
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_preview_step_n(yaw: i32, pitch: i32, speed: i32, boost: i32, n: i32) -> i32 {
    let Some(c) = Control::new(yaw, pitch, speed, boost) else {
        return 0;
    };
    if !(1..=CAP).contains(&n) {
        return 0;
    }
    PREVIEW.with(|r| {
        let Some(p) = *r.borrow() else { return 0 };
        let Some(compiled) = crate::compile_repeat(p, c, n as u32) else {
            return 0;
        };
        *r.borrow_mut() = Some(compiled.end);
        MACRO_STATS.with(|v| {
            let mut v = v.borrow_mut();
            v[0] += u64::from(compiled.compiled_ticks);
            v[1] += u64::from(compiled.scalar_steps);
        });
        1
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_preview_scalar_step_n(
    yaw: i32,
    pitch: i32,
    speed: i32,
    boost: i32,
    n: i32,
) -> i32 {
    let Some(c) = Control::new(yaw, pitch, speed, boost) else {
        return 0;
    };
    if !(1..=CAP).contains(&n) {
        return 0;
    }
    PREVIEW.with(|r| {
        let Some(p) = *r.borrow() else { return 0 };
        let Some(end) = crate::scalar_repeat(p, c, n as u32) else {
            return 0;
        };
        *r.borrow_mut() = Some(end);
        1
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_macro_stat(field: i32) -> i64 {
    MACRO_STATS.with(|r| r.borrow().get(field as usize).map_or(-1, |v| *v as i64))
}

#[unsafe(no_mangle)]
pub extern "C" fn wf_preview_get(f: i32) -> i64 {
    PREVIEW.with(|r| r.borrow().map_or(-1, |p| field(p, f)))
}
/// Full ECS fork is a separate reference path for qualification, never a live commit.
#[unsafe(no_mangle)]
pub extern "C" fn wf_fork_begin() -> i32 {
    FORK.with(|r| {
        *r.borrow_mut() = FLIGHT.with(|f| f.borrow().clone());
        i32::from(r.borrow().is_some())
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_fork_step_n(yaw: i32, pitch: i32, speed: i32, boost: i32, n: i32) -> i32 {
    let Some(c) = Control::new(yaw, pitch, speed, boost) else {
        return 0;
    };
    if !(1..=CAP).contains(&n) {
        return 0;
    }
    FORK.with(|r| {
        let Some(mut f) = r.borrow().clone() else {
            return 0;
        };
        for _ in 0..n {
            let Ok(p) = f.pose() else { return 0 };
            let command = input_command(p, c.yaw, c.pitch, c.speed, c.boost);
            let Ok(q) = predict_pose(p, command) else {
                return 0;
            };
            if !crate::world_program::permit_fork(p, q) || f.apply(command).is_err() {
                return 0;
            }
        }
        *r.borrow_mut() = Some(f);
        1
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_fork_get(f: i32) -> i64 {
    FORK.with(|r| {
        r.borrow().as_ref().map_or(-1, |a| {
            if f == 10 {
                a.digest() as i64
            } else {
                a.pose().map_or(-1, |p| field(p, f))
            }
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_clear_branches() {
    PREVIEW.with(|r| *r.borrow_mut() = None);
    FORK.with(|r| *r.borrow_mut() = None);
    PLAN.with(|r| *r.borrow_mut() = None);
}
fn norm(v: [f64; 3]) -> f64 {
    v.iter().map(|x| x * x).sum::<f64>().sqrt()
}
fn delta(p: Pose, t: [i64; 3]) -> [f64; 3] {
    std::array::from_fn(|i| (t[i] - p.position[i]) as f64)
}
fn dist(p: Pose, t: [i64; 3]) -> f64 {
    norm(delta(p, t))
}
pub(crate) fn reached(p: Pose, t: [i64; 3]) -> bool {
    dist(p, t) < 2500. && norm(p.velocity.map(|x| x as f64)) < 300.
}
fn angle(a: f64) -> f64 {
    (a + 500000.).rem_euclid(1e6) - 500000.
}
fn round_js(a: f64) -> i32 {
    (a + 0.5).floor() as i32
}
fn align(h: i32, p: i32, d: [f64; 3], n: f64) -> f64 {
    let h = h as f64 * TAU / 1e6;
    let p = p as f64 * TAU / 1e6;
    ((h.sin() * p.cos() * d[0] + p.sin() * d[1] - h.cos() * p.cos() * d[2]) / n.max(1.))
        .clamp(0., 1.)
}
pub fn goal_control(p: Pose, t: [i64; 3], index: i32) -> Option<Control> {
    if !(0..VARIANTS).contains(&index) {
        return None;
    }
    let d = delta(p, t);
    let n = norm(d);
    if n <= 1800. {
        return Control::new(0, 0, 0, 0);
    }
    let (turn, gain, power) = if index == 0 {
        (0.18, 0.065, 3)
    } else {
        let i = (index - 1) as usize;
        (
            [0.18, 0.55, 1.][i / 4],
            [0.065, 0.3][(i % 4) / 2],
            [1, 3][i % 2],
        )
    };
    let yaw = angle(d[0].atan2(-d[2]) * 1e6 / TAU - p.heading as f64);
    let pitch = d[1].atan2(d[0].hypot(d[2])) * 1e6 / TAU - p.pitch as f64;
    let dy = round_js(yaw * turn).clamp(-4096, 4096);
    let dp = round_js(pitch * turn).clamp(-4096, 4096);
    let a = if index == 0 {
        align(p.heading, p.pitch, d, n)
    } else {
        align(p.heading + dy, (p.pitch + dp).clamp(-250000, 250000), d, n)
    };
    let speed = if index == 0 {
        round_js(n * gain * a.powi(power)).clamp(0, 8192)
    } else {
        round_js(
            (n * gain)
                .min(8192.)
                .min((2. * 650. * (n - 1700.).max(0.)).sqrt())
                * a.powi(power),
        )
        .clamp(0, 8192)
    };
    Control::new(dy, dp, speed, 0)
}
#[derive(Clone, Copy, Debug)]
pub struct GoalPlan {
    pub index: i32,
    pub ticks: i32,
    pub work: i32,
    pub lower: i32,
    pub end: Pose,
}
fn goal_bound(p: Pose, t: [i64; 3]) -> i32 {
    // Every axis changes speed by <=1000, and a bounded goal command never
    // increases its magnitude above max(initial abs velocity,8192).
    // Triangle inequality: distance travelled per tick <= Euclidean speed bound.
    let cap = norm(p.velocity.map(|v| v.abs().max(8192) as f64));
    let v0 = norm(p.velocity.map(|v| v as f64));
    let needed = (dist(p, t) - 2500.).max(0.);
    let mut total = 0.;
    for k in 0..=CAP {
        if total >= needed {
            return k;
        }
        total += cap.min(v0 + 1000. * 3f64.sqrt() * (k + 1) as f64);
    }
    CAP + 1
}
pub fn plan_goal(p: Pose, t: [i64; 3], incumbent: i32) -> Option<GoalPlan> {
    if t.iter()
        .any(|v| !(-POSITION_LIMIT..=POSITION_LIMIT).contains(v))
    {
        return None;
    }
    let lower = goal_bound(p, t);
    let mut best = None;
    let mut limit = CAP;
    let mut work = 0;
    // Keep an incumbent on ties; stop a rollout once it can no longer improve.
    let first = if (0..VARIANTS).contains(&incumbent) {
        incumbent
    } else {
        0
    };
    for k in 0..VARIANTS {
        let index = (first + k) % VARIANTS;
        let mut s = p;
        if reached(s, t) {
            return Some(GoalPlan {
                index,
                ticks: 0,
                work,
                lower: 0,
                end: s,
            });
        }
        for tick in 1..=limit {
            s = goal_control(s, t, index)?.advance(s)?;
            work += 1;
            if reached(s, t) {
                if best.is_none() || tick < limit {
                    limit = tick;
                    best = Some(GoalPlan {
                        index,
                        ticks: tick,
                        work,
                        lower,
                        end: s,
                    })
                }
                break;
            }
        }
        if best.is_some() && limit == lower {
            break;
        }
    }
    best.map(|mut b| {
        b.work = work;
        b
    })
}
/// Independent slow reference: full cloned ECS, receipt generation, unpruned
/// rollout of every controller. Identical control function and horizon.
pub fn reference_plan(flight: &Flight, target: [i64; 3]) -> Option<GoalPlan> {
    if target
        .iter()
        .any(|v| !(-POSITION_LIMIT..=POSITION_LIMIT).contains(v))
    {
        return None;
    }
    let p = flight.pose().ok()?;
    let lower = goal_bound(p, target);
    let mut best: Option<GoalPlan> = None;
    let mut work = 0;
    for index in 0..VARIANTS {
        let mut f = flight.clone();
        let mut s = p;
        if reached(s, target) {
            return Some(GoalPlan {
                index,
                ticks: 0,
                work,
                lower: 0,
                end: s,
            });
        }
        for tick in 1..=CAP {
            let c = goal_control(s, target, index)?;
            s = f
                .apply(input_command(s, c.yaw, c.pitch, c.speed, c.boost))
                .ok()?
                .after;
            work += 1;
            if reached(s, target) {
                if best.is_none_or(|b| tick < b.ticks) {
                    best = Some(GoalPlan {
                        index,
                        ticks: tick,
                        work,
                        lower,
                        end: s,
                    });
                }
                break;
            }
        }
    }
    best.map(|mut p| {
        p.work = work;
        p
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_goal_reference(x: i64, y: i64, z: i64) -> i32 {
    PLAN.with(|r| {
        *r.borrow_mut() = FLIGHT.with(|f| reference_plan(f.borrow().as_ref()?, [x, y, z]));
        i32::from(r.borrow().is_some())
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_goal_plan(x: i64, y: i64, z: i64, incumbent: i32) -> i32 {
    PLAN.with(|r| {
        *r.borrow_mut() = live_pose().and_then(|p| plan_goal(p, [x, y, z], incumbent));
        i32::from(r.borrow().is_some())
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_goal_get(f: i32) -> i64 {
    PLAN.with(|r| {
        r.borrow().map_or(-1, |p| match f {
            0 => p.index as i64,
            1 => p.ticks as i64,
            2 => p.work as i64,
            3 => p.lower as i64,
            10..=19 => field(p.end, f - 10),
            _ => -1,
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_goal_step(x: i64, y: i64, z: i64, index: i32) -> i32 {
    let t = [x, y, z];
    if t.iter()
        .any(|v| !(-POSITION_LIMIT..=POSITION_LIMIT).contains(v))
    {
        return 0;
    }
    let Some(c) = live_pose().and_then(|p| goal_control(p, t, index)) else {
        return 0;
    };
    super::wf_step(c.yaw, c.pitch, c.speed, i32::from(c.boost))
}
/// Sample a goal path in a full cloned ECS world; no live changes.
#[unsafe(no_mangle)]
pub extern "C" fn wf_fork_goal_n(x: i64, y: i64, z: i64, index: i32, n: i32) -> i32 {
    let target = [x, y, z];
    if target
        .iter()
        .any(|v| !(-POSITION_LIMIT..=POSITION_LIMIT).contains(v))
        || !(1..=CAP).contains(&n)
        || !(0..VARIANTS).contains(&index)
    {
        return 0;
    }
    FORK.with(|r| {
        let Some(mut f) = r.borrow().clone() else {
            return 0;
        };
        for _ in 0..n {
            let Ok(p) = f.pose() else { return 0 };
            let Some(c) = goal_control(p, target, index) else {
                return 0;
            };
            let command = input_command(p, c.yaw, c.pitch, c.speed, c.boost);
            let Ok(q) = predict_pose(p, command) else {
                return 0;
            };
            if !crate::world_program::permit_fork(p, q) || f.apply(command).is_err() {
                return 0;
            }
        }
        *r.borrow_mut() = Some(f);
        1
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preview_exact_and_isolated() {
        assert_eq!(super::super::wf_init(), 1);
        for n in 0..30 {
            assert_eq!(super::super::wf_step(n * 3, -n, 1000, 0), 1)
        }
        let digest = super::super::wf_get(10);
        assert_eq!(wf_preview_begin(), 1);
        assert_eq!(wf_fork_begin(), 1);
        for n in 0..20 {
            assert_eq!(wf_preview_step_n(300 - n * 20, 50, n * 380, 1, 25), 1);
            assert_eq!(wf_fork_step_n(300 - n * 20, 50, n * 380, 1, 25), 1);
            for f in 0..10 {
                assert_eq!(wf_preview_get(f), wf_fork_get(f))
            }
        }
        assert_eq!(super::super::wf_get(10), digest);
        let before = wf_preview_get(0);
        assert_eq!(wf_preview_step_n(4097, 0, 100, 0, 3), 0);
        assert_eq!(wf_preview_get(0), before);
        for n in 0..20 {
            for _ in 0..25 {
                assert_eq!(super::super::wf_step(300 - n * 20, 50, n * 380, 1), 1)
            }
        }
        assert_eq!(super::super::wf_get(10), wf_fork_get(10));
    }
    #[test]
    fn plan_is_nonmutating_and_replayable() {
        assert_eq!(super::super::wf_init(), 1);
        let digest = super::super::wf_get(10);
        assert_eq!(wf_goal_plan(123456, 32456, -40000, -1), 1);
        assert_eq!(super::super::wf_get(10), digest);
        let n = wf_goal_get(1);
        let index = wf_goal_get(0) as i32;
        assert!(n >= wf_goal_get(3));
        for _ in 0..n {
            assert_eq!(wf_goal_step(123456, 32456, -40000, index), 1)
        }
        for f in 0..10 {
            assert_eq!(super::super::wf_get(f), wf_goal_get(f + 10))
        }
    }
}
