//! Revisioned deterministic scene, typed mission compiler and verified live replay.
//! Geometry is authoritative for the local single-ship simulation, not real-world physics.
use crate::{Control, FLIGHT, field, goal_control, input_command, live_pose, reached};
use std::cell::RefCell;
use warp_core::{Flight, POSITION_LIMIT, Pose, predict_pose};
const OBJECTS: usize = 10;
const MAX_TICKS: usize = 3600;
const MAX_OPS: u32 = 16;
const MAX_WORK: u32 = 500_000;
const HORIZON: usize = 750;
const SCENE_MARGIN: i64 = 2_000_000;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Scene {
    pub seed: u32,
    pub origin: [i64; 3],
}
#[derive(Clone, Copy)]
struct Object {
    kind: i64,
    center: [i64; 3],
    radius: i64,
}
impl Scene {
    pub fn new(seed: u32, origin: [i64; 3]) -> Option<Self> {
        if origin.iter().any(|v| {
            !(-(POSITION_LIMIT - SCENE_MARGIN)..=POSITION_LIMIT - SCENE_MARGIN).contains(v)
        }) {
            return None;
        }
        Some(Self { seed, origin })
    }
    fn transform(&self, v: [i64; 3]) -> [i64; 3] {
        let r = match self.seed % 4 {
            0 => v,
            1 => [-v[2], v[1], v[0]],
            2 => [-v[0], v[1], -v[2]],
            _ => [v[2], v[1], -v[0]],
        };
        std::array::from_fn(|i| self.origin[i] + r[i])
    }
    fn object(&self, index: usize, tick: u64) -> Option<Object> {
        let jitter = i64::from(self.seed.wrapping_mul(2654435761) % 8001) - 4000;
        let phase = (tick % 600 + u64::from(self.seed % 600)) % 600;
        let tri = if phase <= 300 {
            phase as i64
        } else {
            600 - phase as i64
        };
        let moving = (tri - 150) * 400;
        let (kind, p, radius) = match index {
            0 => (0, [0, 0, 0], 5000),
            1 => (1, [0, 0, -300000], 9000),
            2 => (1, [260000, 55000, -430000], 8000),
            3 => (2, [-230000, -30000, -240000], 7000),
            4 => (2, [280000, 30000, 200000], 7000),
            5 => (3, [0, jitter, -145000], 33000),
            6 => (3, [-110000, jitter, -120000], 24000),
            7 => (3, [125000, 40000 + jitter, -335000], 19000),
            8 => (4, [110000 + moving, -40000, 50000], 18000),
            9 => (4, [-30000 + moving, 85000 + jitter, -220000], 16000),
            _ => return None,
        };
        Some(Object {
            kind,
            center: self.transform(p),
            radius,
        })
    }
    pub(crate) fn clear(&self, p: Pose, q: Pose, margin: i64) -> bool {
        for i in 5..OBJECTS {
            let a = self.object(i, p.tick).unwrap();
            let b = self.object(i, q.tick).unwrap();
            let from = std::array::from_fn(|j| i128::from(p.position[j] - a.center[j]));
            let to = std::array::from_fn(|j| i128::from(q.position[j] - b.center[j]));
            if intersects(from, to, a.radius + margin) {
                return false;
            }
        }
        true
    }
    fn contains(&self, p: Pose, margin: i64) -> bool {
        !self.clear(p, p, margin)
    }
}
fn dot(a: [i128; 3], b: [i128; 3]) -> i128 {
    a.into_iter().zip(b).map(|(x, y)| x * y).sum()
}
/// Exact swept point versus linearly moving sphere in relative coordinates.
/// AABB prefilter keeps products bounded even near the outer position limit.
fn intersects(a: [i128; 3], b: [i128; 3], r: i64) -> bool {
    let r = i128::from(r);
    if (0..3).any(|i| a[i].min(b[i]) > r || a[i].max(b[i]) < -r) {
        return false;
    }
    let d = std::array::from_fn(|i| b[i] - a[i]);
    let dd = dot(d, d);
    let aa = dot(a, a);
    let ad = dot(a, d);
    let rr = r * r;
    if dd == 0 || ad >= 0 {
        return aa <= rr;
    }
    if -ad >= dd {
        return dot(b, b) <= rr;
    }
    aa * dd - ad * ad <= rr * dd
}
#[derive(Clone)]
struct Candidate {
    end: Pose,
    controls: Vec<Control>,
    effort: u64,
    detours: u32,
}
fn cost(c: &Candidate, effort: bool) -> (u64, u64) {
    if effort {
        (c.effort, c.controls.len() as u64)
    } else {
        (c.controls.len() as u64, c.effort)
    }
}
fn step_effort(p: Pose, c: Control) -> u64 {
    let a = input_command(p, c.yaw, c.pitch, c.speed, c.boost).acceleration;
    a.into_iter()
        .map(|x| u64::from(x.unsigned_abs()))
        .sum::<u64>()
        + (c.speed as u64 * c.speed as u64) / 8192
}
fn roll(
    scene: Scene,
    p: Pose,
    target: [i64; 3],
    index: i32,
    margin: i64,
    budget: &mut u32,
    limit: usize,
) -> Option<Candidate> {
    let mut s = p;
    let mut commands = Vec::new();
    let mut effort = 0;
    for _ in 0..=limit {
        if reached(s, target) {
            return Some(Candidate {
                end: s,
                controls: commands,
                effort,
                detours: 0,
            });
        }
        if commands.len() == limit || *budget >= MAX_WORK {
            return None;
        }
        let c = goal_control(s, target, index)?;
        let q = c.advance(s)?;
        *budget += 1;
        if !scene.clear(s, q, margin) {
            return None;
        }
        effort += step_effort(s, c);
        commands.push(c);
        s = q;
    }
    None
}
fn best_leg(
    scene: Scene,
    p: Pose,
    target: [i64; 3],
    margin: i64,
    energy: bool,
    budget: &mut u32,
) -> Option<Candidate> {
    if target
        .iter()
        .any(|v| !(-POSITION_LIMIT..=POSITION_LIMIT).contains(v))
    {
        return None;
    }
    let mut best: Option<Candidate> = None;
    for index in 0..13 {
        let limit = if energy {
            HORIZON
        } else {
            best.as_ref().map_or(HORIZON, |c| c.controls.len())
        };
        if let Some(c) = roll(scene, p, target, index, margin, budget, limit) {
            if best
                .as_ref()
                .is_none_or(|b| cost(&c, energy) < cost(b, energy))
            {
                best = Some(c)
            }
        }
        if *budget >= MAX_WORK {
            break;
        }
    }
    best
}
fn join(mut a: Candidate, b: Candidate) -> Option<Candidate> {
    if a.controls.len() + b.controls.len() > MAX_TICKS {
        return None;
    }
    a.controls.extend(b.controls);
    a.end = b.end;
    a.effort += b.effort;
    a.detours += b.detours;
    Some(a)
}
fn navigate(
    scene: Scene,
    p: Pose,
    target: [i64; 3],
    margin: i64,
    energy: bool,
    budget: &mut u32,
) -> Option<Candidate> {
    let mut best = best_leg(scene, p, target, margin, energy, budget);
    // A safe direct result is a strong incumbent; detours are considered for
    // blocked direct routes (or effort optimization). No global optimum claim.
    if best.is_some() && !energy {
        return best;
    }
    let midpoint = std::array::from_fn(|i| (p.position[i] + target[i]) / 2);
    let offset = margin + 90000;
    let mut paths = Vec::new();
    for axis in [1, 0, 2] {
        for sign in [-1, 1] {
            let mut waypoint: [i64; 3] = midpoint;
            waypoint[axis] += sign * offset;
            paths.push(vec![waypoint, target]);
        }
    }
    for sign in [-1, 1] {
        let y = scene.origin[1] + sign * (180000 + margin);
        paths.push(vec![
            [p.position[0], y, p.position[2]],
            [target[0], y, target[2]],
            target,
        ]);
    }
    for path in paths {
        if *budget >= MAX_WORK {
            break;
        }
        let mut c = Candidate {
            end: p,
            controls: Vec::new(),
            effort: 0,
            detours: (path.len() - 1) as u32,
        };
        let mut ok = true;
        for t in path {
            let Some(leg) = best_leg(scene, c.end, t, margin, energy, budget) else {
                ok = false;
                break;
            };
            let Some(joined) = join(c.clone(), leg) else {
                ok = false;
                break;
            };
            c = joined;
        }
        if ok
            && best
                .as_ref()
                .is_none_or(|b| cost(&c, energy) < cost(b, energy))
        {
            best = Some(c)
        }
    }
    best
}
#[derive(Clone, Copy)]
struct Run {
    control: Control,
    n: u32,
}
#[derive(Clone)]
struct Program {
    scene: Scene,
    start: Pose,
    start_digest: u64,
    end: Pose,
    end_digest: u64,
    controls: Vec<Control>,
    runs: Vec<Run>,
    points: Vec<[i64; 3]>,
    visits: Vec<i64>,
    margin: i64,
    effort: u64,
    work: u32,
    ops: u32,
    detours: u32,
    energy: bool,
    compiled: u32,
    state: u8,
    cursor: usize,
    expected_digest: u64,
}
impl Program {
    fn new(scene: Scene, f: &Flight) -> Option<Self> {
        let p = f.pose().ok()?;
        if scene.contains(p, 1024) {
            return None;
        }
        Some(Self {
            scene,
            start: p,
            start_digest: f.digest(),
            end: p,
            end_digest: 0,
            controls: vec![],
            runs: vec![],
            points: vec![],
            visits: vec![],
            margin: 1024,
            effort: 0,
            work: 0,
            ops: 0,
            detours: 0,
            energy: false,
            compiled: 0,
            state: 0,
            cursor: 0,
            expected_digest: f.digest(),
        })
    }
    fn append(&mut self, c: Candidate) -> Option<()> {
        if self.controls.len() + c.controls.len() > MAX_TICKS {
            return None;
        }
        self.controls.extend(c.controls);
        self.effort += c.effort;
        self.detours += c.detours;
        self.end = c.end;
        Some(())
    }
    fn go(&mut self, target: [i64; 3]) -> Option<()> {
        let c = navigate(
            self.scene,
            self.end,
            target,
            self.margin,
            self.energy,
            &mut self.work,
        )?;
        self.append(c)
    }
    fn visit(&mut self, id: i64) -> Option<()> {
        if !(0..5).contains(&id) {
            return None;
        }
        let target = self.scene.object(id as usize, self.end.tick)?.center;
        self.go(target)?;
        self.visits.push(id);
        Some(())
    }
    fn wait(&mut self, n: i64, alt: Option<i64>) -> Option<()> {
        if !(1..=480).contains(&n) {
            return None;
        }
        let c = Control::new(0, 0, 0, 0)?;
        let mut p = self.end;
        let mut commands = Vec::new();
        let mut effort = 0;
        // WAIT includes a separate braking prelude, then n stationary ticks.
        for _ in 0..100 {
            if p.velocity == [0; 3] {
                break;
            }
            let q = c.advance(p)?;
            self.work += 1;
            if self.work > MAX_WORK || !self.scene.clear(p, q, self.margin) {
                return None;
            }
            effort += step_effort(p, c);
            commands.push(c);
            p = q;
        }
        if p.velocity != [0; 3] || alt.is_some_and(|y| (p.position[1] - y).abs() > 2500) {
            return None;
        }
        // A stationary hold still checks moving hazards at every time step.
        let compiled = crate::compile_repeat(p, c, n as u32)?;
        let mut q = p;
        for _ in 0..n {
            let next = c.advance(q)?;
            self.work += 1;
            if self.work > MAX_WORK || !self.scene.clear(q, next, self.margin) {
                return None;
            }
            q = next
        }
        if q != compiled.end {
            return None;
        }
        commands.extend(std::iter::repeat_n(c, n as usize));
        self.compiled += compiled.compiled_ticks;
        self.append(Candidate {
            end: q,
            controls: commands,
            effort,
            detours: 0,
        })
    }
    fn op(&mut self, code: i32, a: i64, b: i64) -> Option<()> {
        if self.state != 0 || self.ops >= MAX_OPS {
            return None;
        }
        match code {
            0 => self.visit(a)?, // NAVIGATE
            1 => {
                // AVOID clearance, all obstacle checks use the largest requested margin
                if !(self.margin..=32000).contains(&a) || !self.controls.is_empty() {
                    return None;
                }
                self.margin = a;
                if self.scene.contains(self.end, self.margin) {
                    return None;
                }
            }
            2 => {
                // MAINTAIN absolute altitude relative to scene origin; then stationary hold
                if !(-500000..=500000).contains(&a) {
                    return None;
                }
                let y = self.scene.origin[1] + a;
                self.go([self.end.position[0], y, self.end.position[2]])?;
                self.wait(b, Some(y))?;
            }
            3 => {
                if ![0, 1].contains(&a) {
                    return None;
                }
                self.energy = a == 1;
            } // OPTIMIZE time/effort
            4 => self.wait(a, None)?,
            5 => self.visit(0)?, // RETURN home
            6 => {
                // TRANSIT: physically travel between paired gates, never teleport
                if ![3, 4].contains(&a) {
                    return None;
                }
                self.visit(a)?;
                self.visit(if a == 3 { 4 } else { 3 })?;
            }
            _ => return None,
        }
        self.ops += 1;
        Some(())
    }
    fn finalize(&mut self, f: &Flight) -> Option<()> {
        if self.state != 0
            || self.controls.is_empty()
            || f.digest() != self.start_digest
            || f.pose().ok()? != self.start
        {
            return None;
        }
        let mut fork = f.clone();
        let mut p = self.start;
        self.points = vec![p.position];
        self.runs.clear();
        // Full ECS verification of every exact control and every swept hazard segment.
        for (i, c) in self.controls.iter().copied().enumerate() {
            let q = fork
                .apply(input_command(p, c.yaw, c.pitch, c.speed, c.boost))
                .ok()?
                .after;
            if !self.scene.clear(p, q, self.margin) {
                return None;
            }
            if let Some(last) = self.runs.last_mut().filter(|r| same_control(r.control, c)) {
                last.n += 1
            } else {
                self.runs.push(Run { control: c, n: 1 })
            }
            p = q;
            if (i + 1) % 10 == 0 || i + 1 == self.controls.len() {
                self.points.push(p.position)
            }
        }
        if p != self.end {
            return None;
        }
        // Independently compile each reusable constant-control run and compare
        // the composed terminal state against the full authoritative replay.
        let mut macro_pose = self.start;
        let mut compiled = 0;
        for run in &self.runs {
            let c = crate::compile_repeat(macro_pose, run.control, run.n)?;
            macro_pose = c.end;
            compiled += c.compiled_ticks
        }
        if macro_pose != p {
            return None;
        }
        self.compiled = compiled;
        self.end_digest = fork.digest();
        self.state = 1;
        Some(())
    }
}
fn same_control(a: Control, b: Control) -> bool {
    a.yaw == b.yaw && a.pitch == b.pitch && a.speed == b.speed && a.boost == b.boost
}
thread_local! {
    static SCENE:RefCell<Option<Scene>>=const{RefCell::new(None)};
    static PROGRAM:RefCell<Option<Program>>=const{RefCell::new(None)};
    static BLOCKED:RefCell<bool>=const{RefCell::new(false)};
    static SNAPSHOT:RefCell<Vec<u8>>=const{RefCell::new(Vec::new())};
}
pub(crate) fn world_reset() {
    SCENE.with(|r| *r.borrow_mut() = None);
    PROGRAM.with(|r| *r.borrow_mut() = None);
    BLOCKED.with(|r| *r.borrow_mut() = false);
    SNAPSHOT.with(|r| r.borrow_mut().clear())
}
pub(crate) fn permit(p: Pose, q: Pose) -> bool {
    let clear = SCENE.with(|s| s.borrow().is_none_or(|v| v.clear(p, q, 1024)));
    BLOCKED.with(|r| *r.borrow_mut() = !clear);
    clear
}
pub(crate) fn permit_fork(p: Pose, q: Pose) -> bool {
    crate::atlas_runtime::permit(p, q)
        && SCENE.with(|s| s.borrow().is_none_or(|v| v.clear(p, q, 1024)))
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_last_collision() -> i32 {
    BLOCKED.with(|r| i32::from(*r.borrow()))
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_scene_install(seed: u32, x: i64, y: i64, z: i64) -> i32 {
    if crate::atlas_runtime::installed() {
        return 0;
    }
    if PROGRAM.with(|r| r.borrow().as_ref().is_some_and(|p| p.state == 2)) {
        return 0;
    }
    let Some(s) = Scene::new(seed, [x, y, z]) else {
        return 0;
    };
    let Some(p) = live_pose() else { return 0 };
    if s.contains(p, 1024) {
        return 0;
    }
    PROGRAM.with(|r| *r.borrow_mut() = None);
    SCENE.with(|r| *r.borrow_mut() = Some(s));
    1
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_scene_clear() -> i32 {
    if PROGRAM.with(|r| r.borrow().as_ref().is_some_and(|p| p.state == 2)) {
        return 0;
    }
    SCENE.with(|r| *r.borrow_mut() = None);
    PROGRAM.with(|r| *r.borrow_mut() = None);
    1
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_scene_count() -> i32 {
    SCENE.with(|r| {
        if r.borrow().is_some() {
            OBJECTS as i32
        } else {
            0
        }
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_scene_get(i: i32, f: i32) -> i64 {
    let Some(p) = live_pose() else { return -1 };
    SCENE.with(|r| {
        r.borrow()
            .and_then(|s| s.object(i as usize, p.tick))
            .map_or(-1, |o| match f {
                0 => o.kind,
                1..=3 => o.center[(f - 1) as usize],
                4 => o.radius,
                _ => -1,
            })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_program_begin() -> i32 {
    if PROGRAM.with(|r| r.borrow().as_ref().is_some_and(|p| p.state == 2)) {
        return 0;
    }
    let s = SCENE.with(|r| *r.borrow());
    let p = s.and_then(|s| FLIGHT.with(|f| Program::new(s, f.borrow().as_ref()?)));
    PROGRAM.with(|r| {
        *r.borrow_mut() = p;
        i32::from(r.borrow().is_some())
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_program_op(code: i32, a: i64, b: i64) -> i32 {
    PROGRAM.with(|r| {
        let Some(mut p) = r.borrow().clone() else {
            return 0;
        };
        if p.op(code, a, b).is_none() {
            return 0;
        }
        *r.borrow_mut() = Some(p);
        1
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_program_finalize() -> i32 {
    PROGRAM.with(|r| {
        let Some(mut p) = r.borrow().clone() else {
            return 0;
        };
        let ok = FLIGHT.with(|f| p.finalize(f.borrow().as_ref()?)).is_some();
        if ok {
            *r.borrow_mut() = Some(p)
        }
        i32::from(ok)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_program_get(f: i32) -> i64 {
    PROGRAM.with(|r| {
        r.borrow().as_ref().map_or(-1, |p| match f {
            0 => p.controls.len() as i64,
            1 => p.work as i64,
            2 => p.end_digest as i64,
            3 => p.points.len() as i64,
            4 => p.effort as i64,
            5 => p.runs.len() as i64,
            6 => p.compiled as i64,
            7 => p.detours as i64,
            8 => p.visits.len() as i64,
            9 => p.state as i64,
            10..=19 => field(p.end, f - 10),
            20 => p.start_digest as i64,
            21 => p.margin,
            _ => -1,
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_program_point(i: i32, f: i32) -> i64 {
    PROGRAM.with(|r| {
        r.borrow()
            .as_ref()
            .and_then(|p| p.points.get(i as usize))
            .and_then(|p| p.get(f as usize))
            .copied()
            .unwrap_or(i64::MIN)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_program_visit(i: i32) -> i64 {
    PROGRAM.with(|r| {
        r.borrow()
            .as_ref()
            .and_then(|p| p.visits.get(i as usize))
            .copied()
            .unwrap_or(-1)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_program_commit(start: i64, end: i64) -> i32 {
    PROGRAM.with(|r| {
        let mut r = r.borrow_mut();
        let Some(p) = r.as_mut() else { return 0 };
        if p.state != 1
            || p.start_digest != start as u64
            || p.end_digest != end as u64
            || SCENE.with(|s| *s.borrow()) != Some(p.scene)
        {
            return 0;
        }
        if FLIGHT.with(|f| {
            f.borrow()
                .as_ref()
                .is_none_or(|f| f.digest() != p.start_digest)
        }) {
            return 0;
        }
        p.state = 2;
        1
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_program_step() -> i32 {
    PROGRAM.with(|r| {
        let mut r = r.borrow_mut();
        let Some(p) = r.as_mut() else { return 0 };
        if p.state != 2 {
            return 0;
        }
        let Some(c) = p.controls.get(p.cursor).copied() else {
            return 0;
        };
        FLIGHT.with(|f| {
            let mut f = f.borrow_mut();
            let Some(f) = f.as_mut() else { return 0 };
            if f.digest() != p.expected_digest {
                return 0;
            }
            let Ok(before) = f.pose() else { return 0 };
            let command = input_command(before, c.yaw, c.pitch, c.speed, c.boost);
            let Ok(after) = predict_pose(before, command) else {
                return 0;
            };
            if !p.scene.clear(before, after, p.margin) {
                return 0;
            }
            let Ok(receipt) = f.apply(command) else {
                return 0;
            };
            p.cursor += 1;
            p.expected_digest = receipt.after_digest;
            if p.cursor == p.controls.len() {
                p.state = 3;
                if receipt.after_digest != p.end_digest {
                    return 0;
                }
            }
            1
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_program_cancel() {
    PROGRAM.with(|r| *r.borrow_mut() = None)
}
// Bounded snapshot transfer; explicit expected digest and canonical Flight::restore.
#[unsafe(no_mangle)]
pub extern "C" fn wf_snapshot_begin() -> i32 {
    SNAPSHOT.with(|r| {
        *r.borrow_mut() =
            FLIGHT.with(|f| f.borrow().as_ref().map_or_else(Vec::new, Flight::snapshot));
        r.borrow().len() as i32
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_snapshot_byte(i: i32) -> i32 {
    SNAPSHOT.with(|r| r.borrow().get(i as usize).map_or(-1, |x| i32::from(*x)))
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_restore_begin(n: i32) -> i32 {
    if crate::atlas_runtime::active() {
        return 0;
    }
    if !(1..=4096).contains(&n)
        || PROGRAM.with(|r| r.borrow().as_ref().is_some_and(|p| p.state == 2))
    {
        return 0;
    }
    SNAPSHOT.with(|r| *r.borrow_mut() = vec![0; n as usize]);
    1
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_restore_byte(i: i32, v: i32) -> i32 {
    if !(0..=255).contains(&v) {
        return 0;
    }
    SNAPSHOT.with(|r| {
        let mut r = r.borrow_mut();
        let Some(b) = r.get_mut(i as usize) else {
            return 0;
        };
        *b = v as u8;
        1
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_restore_finish(digest: i64) -> i32 {
    if crate::atlas_runtime::active() {
        return 0;
    }
    if PROGRAM.with(|r| r.borrow().as_ref().is_some_and(|p| p.state == 2)) {
        return 0;
    }
    let f = SNAPSHOT.with(|r| Flight::restore(&r.borrow()).ok());
    let Some(f) = f else { return 0 };
    if f.digest() != digest as u64
        || f.pose()
            .ok()
            .is_none_or(|p| !crate::atlas_runtime::permit(p, p))
    {
        return 0;
    }
    if SCENE.with(|s| {
        s.borrow()
            .is_some_and(|s| f.pose().ok().is_none_or(|p| s.contains(p, 1024)))
    }) {
        return 0;
    }
    FLIGHT.with(|r| *r.borrow_mut() = Some(f));
    PROGRAM.with(|r| *r.borrow_mut() = None);
    crate::wf_clear_branches();
    1
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn swept_geometry_checks_crossing_and_moving_relative_segments() {
        assert!(intersects([-100, 0, 0], [100, 0, 0], 10));
        assert!(intersects([0, -100, 0], [0, 100, 0], 10));
        assert!(intersects([-100, 10, 0], [100, 10, 0], 10));
        assert!(!intersects([-100, 11, 0], [100, 11, 0], 10));
        assert!(!intersects(
            [1_000_000_000_000, 0, 0],
            [1_000_000_000_001, 0, 0],
            10
        ));
    }
    #[test]
    fn station_mission_detours_and_replays_exactly() {
        assert_eq!(crate::wf_init(), 1);
        assert_eq!(wf_scene_install(0, 0, 0, 0), 1);
        let start = crate::wf_get(10);
        assert_eq!(wf_program_begin(), 1);
        assert_eq!(wf_program_op(1, 2048, 0), 1);
        assert_eq!(wf_program_op(0, 1, 0), 1);
        assert!(wf_program_get(7) > 0);
        assert_eq!(wf_program_op(4, 60, 0), 1);
        assert_eq!(wf_program_op(5, 0, 0), 1);
        assert_eq!(wf_program_finalize(), 1);
        assert_eq!(crate::wf_get(10), start);
        let end = wf_program_get(2);
        let n = wf_program_get(0);
        assert_eq!(wf_program_commit(start, end), 1);
        assert_eq!(wf_scene_clear(), 0);
        for _ in 0..n {
            assert_eq!(wf_program_step(), 1)
        }
        assert_eq!(crate::wf_get(10), end);
        assert_eq!(wf_program_get(9), 3);
        assert_eq!(wf_program_step(), 0);
    }
    #[test]
    fn stale_program_and_snapshot_are_bound() {
        assert_eq!(crate::wf_init(), 1);
        assert_eq!(wf_scene_install(1, 0, 0, 0), 1);
        assert_eq!(wf_program_begin(), 1);
        assert_eq!(wf_program_op(4, 20, 0), 1);
        assert_eq!(wf_program_finalize(), 1);
        let start = wf_program_get(20);
        let end = wf_program_get(2);
        let n = wf_snapshot_begin();
        let data: Vec<_> = (0..n).map(|i| wf_snapshot_byte(i)).collect();
        assert_eq!(crate::wf_step(0, 0, 1000, 0), 1);
        assert_eq!(wf_program_commit(start, end), 0);
        assert_eq!(wf_restore_begin(n), 1);
        for (i, v) in data.into_iter().enumerate() {
            assert_eq!(wf_restore_byte(i as i32, v), 1)
        }
        assert_eq!(wf_restore_finish(start), 1);
        assert_eq!(crate::wf_get(10), start);
        assert_eq!(wf_program_commit(start, end), 0);
    }
}
