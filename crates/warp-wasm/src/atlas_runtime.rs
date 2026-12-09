//! Canonical Atlas pack adapter. V7 Flight remains the only physical authority.
//! Every accepted transition is checked against the admitted static geometry.
//! Explicit pack install and commit; no autonomous install or source guess.
use crate::atlas_binding::{MissionContract, compile_atlas_mission, verify_atlas_mission};
use crate::{FLIGHT, input_command, live_pose};
use std::cell::RefCell;
use warp_atlas::{Atlas, MAX_BYTES, QueryStats};
use warp_core::{Flight, FlightCommand, MAX_REPLAY_COMMANDS, Pose};
mod catalog;
const MAX_VISITS: usize = 12;
thread_local! {
 static ATLAS:RefCell<Option<Atlas>>=const{RefCell::new(None)};
 static BYTES:RefCell<Vec<u8>>=const{RefCell::new(Vec::new())};
 static PENDING:RefCell<Option<Pending>>=const{RefCell::new(None)};
 static REQUEST:RefCell<Vec<(usize,u32)>>=const{RefCell::new(Vec::new())};
 static PUBLISHED_PACK: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
 static CACHE:RefCell<SolutionMemory>=const{RefCell::new(SolutionMemory::new())};
}
#[derive(Clone, Debug, PartialEq, Eq)]
struct Visit {
    // Exact physical origin of this independently compiled leg.
    origin: Pose,
    index: usize,
    complete_at: usize,
    candidate_ticks: usize,
    digest: u64,
}
#[derive(Clone)]
struct Pending {
    commands: Vec<FlightCommand>,
    trace: Vec<[i64; 3]>,
    visits: Vec<Visit>,
    start: u64,
    end: u64,
    candidate_ticks: usize,
    reused_candidate_ticks: usize,
    reused_visits: usize,
    cursor: usize,
    expected: u64,
    active: bool,
    done: bool,
    cancelled: bool,
}
// Internal accepted prefix; never imported from an untrusted source.
struct Cache {
    root: Vec<u8>,
    requests: Vec<(usize, u32)>,
    plan: Pending,
}
// Root-scoped prefix trie: one edge per unique visit+dwell suffix. Each
// edge owns only its own command and trace segment. No hash-only identity,
// disk import, or authority transfer. Whole-graph eviction is deterministic.
const GRAPH_NODES: usize = 128;
const GRAPH_TICKS: usize = 30_000;
#[derive(Clone)]
struct Edge {
    parent: Option<usize>,
    request: (usize, u32),
    commands: Vec<FlightCommand>,
    trace: Vec<[i64; 3]>,
    visit: Visit,
    work: usize,
}
struct SolutionGraph {
    root: Vec<u8>,
    start: u64,
    origin: [i64; 3],
    pose: Option<Pose>,
    edges: Vec<Edge>,
    ticks: usize,
}
impl SolutionGraph {
    const fn new() -> Self {
        Self {
            root: Vec::new(),
            start: 0,
            origin: [0; 3],
            pose: None,
            edges: Vec::new(),
            ticks: 0,
        }
    }
    fn bind(&mut self, f: &Flight) -> Option<()> {
        let root = f.snapshot();
        if self.root != root || self.start != f.digest() {
            *self = Self::new();
            self.root = root;
            self.start = f.digest();
            let pose = f.pose().ok()?;
            self.origin = pose.position;
            self.pose = Some(pose);
        }
        Some(())
    }
    fn child(&self, parent: Option<usize>, request: (usize, u32)) -> Option<usize> {
        self.edges
            .iter()
            .position(|e| e.parent == parent && e.request == request)
    }
    fn best_path(&self, requests: &[(usize, u32)]) -> Vec<usize> {
        // Bounded trie search: each retained edge is visited at most once.
        fn walk(
            g: &SolutionGraph,
            parent: Option<usize>,
            requests: &[(usize, u32)],
            path: &mut Vec<usize>,
            exact: usize,
            best: &mut (usize, Vec<usize>),
        ) {
            if (path.len(), exact) > (best.1.len(), best.0) {
                *best = (exact, path.clone());
            }
            let Some(r) = requests.get(path.len()) else {
                return;
            };
            for (i, e) in g.edges.iter().enumerate() {
                if e.parent == parent && e.request.0 == r.0 {
                    path.push(i);
                    walk(
                        g,
                        Some(i),
                        requests,
                        path,
                        exact + usize::from(e.request == *r),
                        best,
                    );
                    path.pop();
                }
            }
        }
        let mut best = (0, Vec::new());
        walk(self, None, requests, &mut Vec::new(), 0, &mut best);
        best.1
    }
    fn prefix(&self, requests: &[(usize, u32)]) -> Option<Cache> {
        let path = self.best_path(requests);
        let mut commands = Vec::new();
        let mut trace = vec![self.origin];
        let mut visits = Vec::new();
        let mut stored_requests = Vec::new();
        for i in path {
            let e = &self.edges[i];
            commands.extend_from_slice(&e.commands);
            trace.extend_from_slice(&e.trace);
            visits.push(e.visit.clone());
            stored_requests.push(e.request);
        }
        let last = visits.last()?;
        let candidate_ticks = last.candidate_ticks;
        let end = last.digest;
        Some(Cache {
            root: self.root.clone(),
            requests: stored_requests,
            plan: Pending {
                commands,
                trace,
                visits,
                start: self.start,
                end,
                candidate_ticks,
                reused_candidate_ticks: 0,
                reused_visits: 0,
                cursor: 0,
                expected: self.start,
                active: false,
                done: false,
                cancelled: false,
            },
        })
    }
    fn insert(&mut self, requests: &[(usize, u32)], p: &Pending) {
        // Only internal successfully compiled, replay-checked plans reach here.
        // Preflight shape before any graph mutation.
        if requests.len() != p.visits.len()
            || p.start != self.start
            || p.trace.first() != Some(&self.origin)
            || p.trace.len() != p.commands.len() + 1
            || p.commands.len() > GRAPH_TICKS
            || requests.len() > GRAPH_NODES
        {
            return;
        }
        let mut previous = 0;
        let mut previous_work = 0;
        for (r, v) in requests.iter().zip(&p.visits) {
            if r.0 != v.index
                || v.complete_at <= previous
                || v.complete_at > p.commands.len()
                || v.candidate_ticks < previous_work
                || v.candidate_ticks > 500_000
            {
                return;
            }
            previous = v.complete_at;
            previous_work = v.candidate_ticks;
        }
        if previous != p.commands.len() {
            return;
        }
        let mut parent = None;
        let mut prefix = 0;
        let mut offset = 0;
        for (&r, v) in requests.iter().zip(&p.visits) {
            let Some(i) = self.child(parent, r) else {
                break;
            };
            let e = &self.edges[i];
            if e.visit != *v
                || e.commands != p.commands[offset..v.complete_at]
                || e.trace != p.trace[offset + 1..=v.complete_at]
            {
                self.edges.clear();
                self.ticks = 0;
                prefix = 0;
                offset = 0;
                parent = None;
                break;
            }
            prefix += 1;
            offset = v.complete_at;
            parent = Some(i);
        }
        if self.edges.len() + requests.len() - prefix > GRAPH_NODES
            || self.ticks + p.commands.len() - offset > GRAPH_TICKS
        {
            self.edges.clear();
            self.ticks = 0;
            prefix = 0;
            offset = 0;
            parent = None;
        }
        let mut prior_work = if prefix == 0 {
            0
        } else {
            p.visits[prefix - 1].candidate_ticks
        };
        for (&r, v) in requests[prefix..].iter().zip(&p.visits[prefix..]) {
            self.edges.push(Edge {
                parent,
                request: r,
                commands: p.commands[offset..v.complete_at].to_vec(),
                trace: p.trace[offset + 1..=v.complete_at].to_vec(),
                visit: v.clone(),
                work: v.candidate_ticks - prior_work,
            });
            prior_work = v.candidate_ticks;
            self.ticks += v.complete_at - offset;
            offset = v.complete_at;
            parent = Some(self.edges.len() - 1);
        }
    }
}
// The static Atlas and controller are autonomous in absolute time: only
// command identity, receipt digest and tick labels change. Compare all
// physical fields, not just position, distance, or a lossy hash.
fn same_physical_pose(mut a: Pose, mut b: Pose) -> bool {
    a.tick = 0;
    b.tick = 0;
    a == b
}

const MEMORY_ROOTS: usize = 4;
struct SolutionMemory {
    // Oldest to newest accepted exact roots; aggregate retained bounds.
    roots: Vec<SolutionGraph>,
    // Separate bounded, read-only release catalog, admitted only for exact pack bytes.
    catalog: Vec<catalog::Record<'static>>,
}
impl SolutionMemory {
    const fn new() -> Self {
        Self {
            roots: Vec::new(),
            catalog: Vec::new(),
        }
    }
    fn prefix(&self, f: &Flight, requests: &[(usize, u32)]) -> Option<Cache> {
        let pose = f.pose().ok()?;
        let root = f.snapshot();
        let digest = f.digest();
        let (_, graph) = self
            .roots
            .iter()
            .filter_map(|g| {
                if !g.pose.is_some_and(|p| same_physical_pose(p, pose)) {
                    return None;
                }
                let path = g.best_path(requests);
                let count = path.len();
                if count == 0 {
                    return None;
                }
                let exact = g.root == root && g.start == digest;
                let matching = path
                    .iter()
                    .zip(requests)
                    .filter(|(i, r)| g.edges[**i].request == **r)
                    .count();
                Some(((count, matching, exact), g))
            })
            .max_by_key(|(score, _)| *score)?;
        graph.prefix(requests)
    }
    /// A leg is reusable independently of the prefix that reached its origin.
    /// All physical pose fields other than absolute tick remain exact; no spatial
    /// tolerance, approximate hash, or externally supplied command is trusted.
    fn leg(
        &self,
        origin: Pose,
        destination: usize,
        dwell: u32,
    ) -> Option<std::borrow::Cow<'_, Edge>> {
        self.roots
            .iter()
            .rev()
            .flat_map(|g| g.edges.iter().rev())
            .filter(|e| e.request.0 == destination && same_physical_pose(e.visit.origin, origin))
            .max_by_key(|e| (e.request.1 == dwell, e.work))
            .map(std::borrow::Cow::Borrowed)
            .or_else(|| {
                catalog::leg(&self.catalog, origin, destination).map(std::borrow::Cow::Owned)
            })
    }
    fn insert(&mut self, f: &Flight, requests: &[(usize, u32)], p: &Pending) -> Option<()> {
        let root = f.snapshot();
        let digest = f.digest();
        let mut graph = if let Some(i) = self
            .roots
            .iter()
            .position(|g| g.root == root && g.start == digest)
        {
            self.roots.remove(i)
        } else {
            SolutionGraph::new()
        };
        graph.bind(f)?;
        graph.insert(requests, p);
        if !graph.edges.is_empty() {
            self.roots.push(graph);
        }
        while self.roots.len() > MEMORY_ROOTS
            || self.roots.iter().map(|g| g.edges.len()).sum::<usize>() > GRAPH_NODES
            || self.roots.iter().map(|g| g.ticks).sum::<usize>() > GRAPH_TICKS
        {
            self.roots.remove(0);
        }
        Some(())
    }
}
pub(crate) fn reset() {
    PUBLISHED_PACK.with(|p| p.set(false));
    CACHE.with(|c| *c.borrow_mut() = SolutionMemory::new());
    ATLAS.with(|s| *s.borrow_mut() = None);
    BYTES.with(|s| s.borrow_mut().clear());
    PENDING.with(|s| *s.borrow_mut() = None);
    REQUEST.with(|s| s.borrow_mut().clear());
}
pub(crate) fn installed() -> bool {
    ATLAS.with(|a| a.borrow().is_some())
}
pub(crate) fn active() -> bool {
    PENDING.with(|p| p.borrow().as_ref().is_some_and(|p| p.active))
}
fn clear(a: &Atlas, p: Pose, q: Pose) -> bool {
    a.collides(p.position, q.position, 1024, &mut QueryStats::default())
        .is_ok_and(|blocked| !blocked)
}
pub(crate) fn permit(p: Pose, q: Pose) -> bool {
    ATLAS.with(|a| a.borrow().as_ref().is_none_or(|a| clear(a, p, q)))
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_atlas_load_begin(n: i32) -> i32 {
    if !(1..=MAX_BYTES as i32).contains(&n) || active() {
        return 0;
    }
    BYTES.with(|b| *b.borrow_mut() = vec![0; n as usize]);
    1
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_atlas_load_byte(i: i32, v: i32) -> i32 {
    if !(0..=255).contains(&v) {
        return 0;
    }
    BYTES.with(|b| {
        let mut b = b.borrow_mut();
        let Some(x) = b.get_mut(i as usize) else {
            return 0;
        };
        *x = v as u8;
        1
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_atlas_install() -> i32 {
    if active() {
        return 0;
    }
    let Some(a) = BYTES.with(|b| Atlas::from_bytes(&b.borrow()).ok()) else {
        return 0;
    };
    let Some(p) = live_pose() else { return 0 };
    if !clear(&a, p, p) {
        return 0;
    }
    if crate::wf_scene_clear() != 1 {
        return 0;
    }
    PUBLISHED_PACK.with(|p| p.set(BYTES.with(|b| b.borrow().as_slice() == catalog::PACK)));
    ATLAS.with(|x| *x.borrow_mut() = Some(a));
    CACHE.with(|c| *c.borrow_mut() = SolutionMemory::new());
    PENDING.with(|p| *p.borrow_mut() = None);
    REQUEST.with(|r| r.borrow_mut().clear());
    BYTES.with(|b| b.borrow_mut().clear());
    1
}
/// Opt-in to immutable release witnesses, never browser-supplied commands.
#[unsafe(no_mangle)]
pub extern "C" fn wf_atlas_enable_catalog() -> i32 {
    if active() || !installed() || !PUBLISHED_PACK.with(|p| p.get()) {
        return 0;
    }
    CACHE.with(|c| {
        let mut c = c.borrow_mut();
        if c.catalog.is_empty() {
            let Some(edges) = catalog::load(wf_atlas_count() as usize) else {
                return 0;
            };
            c.catalog = edges;
        }
        c.catalog.len() as i32
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_atlas_count() -> i32 {
    ATLAS.with(|a| {
        a.borrow()
            .as_ref()
            .map_or(0, |a| a.destinations().len() as i32)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_atlas_destination(i: i32, f: i32) -> i64 {
    ATLAS.with(|a| {
        a.borrow()
            .as_ref()
            .and_then(|a| a.destinations().get(i as usize))
            .and_then(|p| p.position.get(f as usize))
            .copied()
            .unwrap_or(i64::MIN)
    })
}
fn near(p: Pose, target: [i64; 3]) -> bool {
    crate::atlas_binding::within_radius(p.position, target, 2500)
        && crate::atlas_binding::within_radius(p.velocity, [0; 3], 300)
}
#[cfg(test)]
fn compile(
    a: &Atlas,
    initial: &Flight,
    requests: &[(usize, u32)],
    cache: Option<&Cache>,
) -> Option<Pending> {
    compile_with_memory(a, initial, requests, cache, None)
}
fn compile_with_memory(
    a: &Atlas,
    initial: &Flight,
    requests: &[(usize, u32)],
    cache: Option<&Cache>,
    memory: Option<&SolutionMemory>,
) -> Option<Pending> {
    if requests.is_empty() || requests.len() > MAX_VISITS {
        return None;
    }
    let mut flight = initial.clone();
    let start = flight.digest();
    let mut commands = vec![];
    let mut trace = vec![flight.pose().ok()?.position];
    let mut visits = vec![];
    let mut candidate_ticks = 0usize;
    let mut reused_visits = 0;
    let mut reused_candidate_ticks = 0;
    let root = initial.snapshot();
    let pose = initial.pose().ok()?;
    if let Some(cached) = cache.filter(|c| {
        (c.root == root && c.plan.start == start)
            || Flight::restore(&c.root).is_ok_and(|old| {
                old.digest() == c.plan.start
                    && old.pose().is_ok_and(|p| same_physical_pose(p, pose))
            })
    }) {
        let mut exact = cached.root == root && cached.plan.start == start;
        let n = cached
            .requests
            .iter()
            .zip(requests)
            .take_while(|(a, b)| a.0 == b.0)
            .count();
        let mut offset = 0;
        for (k, (&(i, dwell), &(_, old_dwell))) in
            requests[..n].iter().zip(&cached.requests[..n]).enumerate()
        {
            let origin = flight.pose().ok()?;
            let v = cached.plan.visits.get(k)?;
            let end = v.complete_at;
            let moving_end = end.checked_sub(old_dwell as usize + 1)?;
            if v.index != i
                || !same_physical_pose(v.origin, origin)
                || moving_end < offset
                || end > MAX_REPLAY_COMMANDS
                || v.candidate_ticks < candidate_ticks
                || v.candidate_ticks > 500_000
                || !(1..=480).contains(&dwell)
                || !(1..=480).contains(&old_dwell)
            {
                return None;
            }
            let goal = a.destinations().get(i)?;
            // All movement controls are autonomous in absolute time. After the
            // first brake step the ship is stationary, so changing only the
            // number of stationary steps preserves the next leg's full pose.
            for (j, &stored) in cached
                .plan
                .commands
                .get(offset..moving_end)?
                .iter()
                .enumerate()
            {
                let before = flight.pose().ok()?;
                if stored.command_id != u128::from(stored.expected_tick) {
                    return None;
                }
                let mut command = stored;
                command.expected_tick = before.tick;
                command.command_id = u128::from(before.tick);
                let after = warp_core::predict_pose(before, command).ok()?;
                if commands.len() >= MAX_REPLAY_COMMANDS
                    || !clear(a, before, after)
                    || cached.plan.trace.get(offset + j + 1) != Some(&after.position)
                    || flight.apply(command).ok()?.after != after
                {
                    return None;
                }
                commands.push(command);
                trace.push(after.position);
            }
            // Regenerate every brake/dwell tick, not an old command identity.
            // Compare the old stationary trace as well, even for shorter dwell.
            for step in 0..=dwell {
                let before = flight.pose().ok()?;
                let c = input_command(before, 0, 0, 0, false);
                let after = warp_core::predict_pose(before, c).ok()?;
                let old_step = (step.min(old_dwell)) as usize;
                if commands.len() >= MAX_REPLAY_COMMANDS
                    || !clear(a, before, after)
                    || !near(after, goal.position)
                    || after.velocity != [0; 3]
                    || (step > 0 && before.position != after.position)
                    || cached.plan.trace.get(moving_end + old_step + 1) != Some(&after.position)
                    || flight.apply(c).ok()?.after != after
                {
                    return None;
                }
                commands.push(c);
                trace.push(after.position);
            }
            exact &= dwell == old_dwell;
            let digest = flight.digest();
            if exact && digest != v.digest {
                return None;
            }
            candidate_ticks = v.candidate_ticks;
            visits.push(Visit {
                origin,
                index: i,
                complete_at: commands.len(),
                candidate_ticks,
                digest,
            });
            offset = end;
            reused_visits += 1;
            reused_candidate_ticks = candidate_ticks;
        }
    }
    let prefix_visits = reused_visits;
    for &(i, dwell) in &requests[prefix_visits..] {
        let origin = flight.pose().ok()?;
        let goal = a.destinations().get(i)?;
        if let Some(edge) = memory.and_then(|m| m.leg(origin, i, dwell)) {
            // Commands belong to an internally accepted leg. Rebase identity,
            // regenerate dwell, and check every physical step and old trace.
            let old_dwell = edge.request.1;
            let moving = edge.commands.len().checked_sub(old_dwell as usize + 1)?;
            if !(1..=480).contains(&dwell)
                || !(1..=480).contains(&old_dwell)
                || edge.trace.len() != edge.commands.len()
                || edge.visit.index != i
            {
                return None;
            }
            for (j, &stored) in edge.commands[..moving].iter().enumerate() {
                let before = flight.pose().ok()?;
                if stored.command_id != u128::from(stored.expected_tick) {
                    return None;
                }
                let mut c = stored;
                c.expected_tick = before.tick;
                c.command_id = u128::from(before.tick);
                let after = warp_core::predict_pose(before, c).ok()?;
                if commands.len() >= MAX_REPLAY_COMMANDS
                    || !clear(a, before, after)
                    || edge.trace.get(j) != Some(&after.position)
                    || flight.apply(c).ok()?.after != after
                {
                    return None;
                }
                commands.push(c);
                trace.push(after.position);
            }
            for step in 0..=dwell {
                let before = flight.pose().ok()?;
                let c = input_command(before, 0, 0, 0, false);
                let after = warp_core::predict_pose(before, c).ok()?;
                if commands.len() >= MAX_REPLAY_COMMANDS
                    || !clear(a, before, after)
                    || !near(after, goal.position)
                    || after.velocity != [0; 3]
                    || (step > 0 && before.position != after.position)
                    || edge.trace.get(moving + step.min(old_dwell) as usize)
                        != Some(&after.position)
                    || flight.apply(c).ok()?.after != after
                {
                    return None;
                }
                commands.push(c);
                trace.push(after.position);
            }
            candidate_ticks = candidate_ticks.checked_add(edge.work)?;
            if candidate_ticks > 500_000 {
                return None;
            }
            reused_candidate_ticks += edge.work;
            reused_visits += 1;
            visits.push(Visit {
                origin,
                index: i,
                complete_at: commands.len(),
                candidate_ticks,
                digest: flight.digest(),
            });
            continue;
        }
        if !near(flight.pose().ok()?, goal.position) {
            let contract = MissionContract {
                atlas: a.identity(),
                start_digest: flight.digest(),
                clearance: 1024,
                waypoint_tolerance: 2500,
                max_arrival_speed: 300,
            };
            let m = compile_atlas_mission(a, &flight.snapshot(), &goal.id, contract).ok()?;
            verify_atlas_mission(a, &flight.snapshot(), &m).ok()?;
            candidate_ticks = candidate_ticks.checked_add(m.candidate_ticks)?;
            if candidate_ticks > 500_000 {
                return None;
            }
            for c in m.commands {
                if commands.len() >= MAX_REPLAY_COMMANDS {
                    return None;
                }
                let before = flight.pose().ok()?;
                let after = warp_core::predict_pose(before, c).ok()?;
                if !clear(a, before, after) {
                    return None;
                }
                let actual = flight.apply(c).ok()?.after;
                if actual != after {
                    return None;
                }
                trace.push(actual.position);
                commands.push(c);
            }
            if flight.digest() != m.expected_end_digest {
                return None;
            }
        }
        // An inspection is completed only after braking to rest and actual dwell.
        for n in 0..=dwell {
            if commands.len() >= MAX_REPLAY_COMMANDS {
                return None;
            }
            let before = flight.pose().ok()?;
            let c = input_command(before, 0, 0, 0, false);
            let after = warp_core::predict_pose(before, c).ok()?;
            if !clear(a, before, after)
                || !near(after, goal.position)
                || after.velocity != [0; 3]
                || (n > 0 && before.position != after.position)
            {
                return None;
            }
            if flight.apply(c).ok()?.after != after {
                return None;
            }
            trace.push(after.position);
            commands.push(c);
        }
        visits.push(Visit {
            origin,
            index: i,
            complete_at: commands.len(),
            candidate_ticks,
            digest: flight.digest(),
        });
    }
    Some(Pending {
        commands,
        trace,
        visits,
        start,
        end: flight.digest(),
        candidate_ticks,
        reused_candidate_ticks,
        reused_visits,
        cursor: 0,
        expected: start,
        active: false,
        done: false,
        cancelled: false,
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_atlas_program_begin() -> i32 {
    if active() || !installed() {
        return 0;
    }
    REQUEST.with(|r| r.borrow_mut().clear());
    PENDING.with(|p| *p.borrow_mut() = None);
    1
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_atlas_program_add(i: i32, dwell: i32) -> i32 {
    if active() || i < 0 || i >= wf_atlas_count() || !(1..=480).contains(&dwell) {
        return 0;
    }
    REQUEST.with(|r| {
        let mut r = r.borrow_mut();
        if r.len() >= MAX_VISITS {
            return 0;
        }
        r.push((i as usize, dwell as u32));
        PENDING.with(|p| *p.borrow_mut() = None);
        1
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_atlas_program_finalize() -> i32 {
    if active() {
        return 0;
    }
    PENDING.with(|p| *p.borrow_mut() = None);
    let result = ATLAS.with(|a| {
        let a = a.borrow();
        let a = a.as_ref()?;
        FLIGHT.with(|f| {
            let f = f.borrow();
            let f = f.as_ref()?;
            REQUEST.with(|r| {
                let requests = r.borrow();
                CACHE.with(|cache| {
                    let mut cache = cache.borrow_mut();
                    let prefix = cache.prefix(f, &requests);
                    let plan = compile_with_memory(a, f, &requests, prefix.as_ref(), Some(&cache))
                        .or_else(|| {
                            if cache.roots.is_empty() && cache.catalog.is_empty() {
                                return None;
                            }
                            // Any failed speculative leg discards cached authority,
                            // then independently attempts the canonical cold path.
                            *cache = SolutionMemory::new();
                            compile_with_memory(a, f, &requests, None, None)
                        })?;
                    cache.insert(f, &requests, &plan)?;
                    Some(plan)
                })
            })
        })
    });
    PENDING.with(|p| {
        *p.borrow_mut() = result;
        i32::from(p.borrow().is_some())
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_atlas_plan(i: i32) -> i32 {
    if wf_atlas_program_begin() != 1 || wf_atlas_program_add(i, 1) != 1 {
        return 0;
    }
    wf_atlas_program_finalize()
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_atlas_get(f: i32) -> i64 {
    PENDING.with(|p| {
        p.borrow().as_ref().map_or(-1, |p| match f {
            0 => p.commands.len() as i64,
            1 => p.start as i64,
            2 => p.end as i64,
            3 => p.trace.len() as i64,
            4 => p.candidate_ticks as i64,
            5 => p.cursor as i64,
            6 => i64::from(p.active),
            7 => i64::from(p.done),
            8 => p.visits.len() as i64,
            10 => p.reused_candidate_ticks as i64,
            11 => p.reused_visits as i64,
            9 => p
                .visits
                .iter()
                .filter(|v| v.complete_at <= p.cursor)
                .count() as i64,
            _ => -1,
        })
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_atlas_waypoint(i: i32, f: i32) -> i64 {
    PENDING.with(|p| {
        p.borrow()
            .as_ref()
            .and_then(|p| p.trace.get(i as usize))
            .and_then(|v| v.get(f as usize))
            .copied()
            .unwrap_or(i64::MIN)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_atlas_visit(i: i32, f: i32) -> i64 {
    PENDING.with(|p| {
        p.borrow()
            .as_ref()
            .and_then(|p| {
                p.visits.get(i as usize).map(|v| match f {
                    0 => v.index as i64,
                    1 => v.complete_at as i64,
                    2 => i64::from(v.complete_at <= p.cursor),
                    _ => -1,
                })
            })
            .unwrap_or(-1)
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_atlas_commit(start: i64, end: i64) -> i32 {
    PENDING.with(|p| {
        let mut p = p.borrow_mut();
        let Some(p) = p.as_mut() else { return 0 };
        if p.active
            || p.done
            || p.cancelled
            || p.cursor != 0
            || p.start != start as u64
            || p.end != end as u64
        {
            return 0;
        }
        let ok = ATLAS.with(|a| {
            let a = a.borrow();
            let Some(a) = a.as_ref() else { return false };
            FLIGHT.with(|f| {
                let f = f.borrow();
                let Some(f) = f.as_ref() else { return false };
                if f.digest() != p.start {
                    return false;
                }
                let mut fork = f.clone();
                for (i, &c) in p.commands.iter().enumerate() {
                    let Ok(before) = fork.pose() else {
                        return false;
                    };
                    let Ok(after) = warp_core::predict_pose(before, c) else {
                        return false;
                    };
                    if !clear(a, before, after)
                        || p.trace.get(i + 1) != Some(&after.position)
                        || fork.apply(c).is_err()
                    {
                        return false;
                    }
                }
                fork.digest() == p.end
            })
        });
        if !ok {
            return 0;
        }
        p.active = true;
        1
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_atlas_step() -> i32 {
    PENDING.with(|p| {
        let mut p = p.borrow_mut();
        let Some(p) = p.as_mut() else { return 0 };
        if !p.active {
            return 0;
        }
        let Some(c) = p.commands.get(p.cursor).copied() else {
            return 0;
        };
        let r = FLIGHT.with(|f| {
            let mut f = f.borrow_mut();
            let f = f.as_mut()?;
            if f.digest() != p.expected {
                return None;
            }
            let before = f.pose().ok()?;
            let after = warp_core::predict_pose(before, c).ok()?;
            if p.trace.get(p.cursor + 1) != Some(&after.position)
                || !permit(before, after)
                || !crate::world_program::permit(before, after)
            {
                return None;
            }
            f.apply(c).ok()
        });
        let Some(r) = r else {
            p.active = false;
            p.cancelled = true;
            return 0;
        };
        p.expected = r.after_digest;
        p.cursor += 1;
        if p.cursor == p.commands.len() {
            p.active = false;
            p.done = p.expected == p.end;
            if !p.done {
                return 0;
            }
        }
        1
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_atlas_cancel() {
    PENDING.with(|p| {
        if let Some(p) = p.borrow_mut().as_mut() {
            p.active = false;
            p.cancelled = true;
        }
    });
    REQUEST.with(|r| r.borrow_mut().clear())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recovered_pack_admission_is_atomic() {
        crate::wf_init();
        let raw = include_bytes!("../../warp-atlas/tests/fixtures/world.wfa");
        assert_eq!(wf_atlas_load_begin(raw.len() as i32), 1);
        for (i, b) in raw.iter().enumerate() {
            assert_eq!(wf_atlas_load_byte(i as i32, *b as i32), 1)
        }
        let before = crate::wf_get(10);
        let result = wf_atlas_install();
        assert_eq!(crate::wf_get(10), before);
        if result == 1 {
            assert!(wf_atlas_count() > 0);
            assert_eq!(crate::wf_scene_install(1, 0, 0, 0), 0);
        }
        assert_eq!(wf_atlas_load_begin(10), 1);
        assert_eq!(wf_atlas_install(), 0);
        assert_eq!(crate::wf_get(10), before);
    }
}

#[cfg(test)]
mod incremental_tests {
    use super::*;
    use std::time::Instant;
    fn equal(a: &Pending, b: &Pending) {
        assert_eq!(a.commands, b.commands);
        assert_eq!(a.trace, b.trace);
        assert_eq!(a.visits, b.visits);
        assert_eq!(a.start, b.start);
        assert_eq!(a.end, b.end);
        assert_eq!(a.candidate_ticks, b.candidate_ticks);
    }
    #[test]
    fn exact_prefix_reuse_on_actual_atlas() {
        let a =
            Atlas::from_bytes(include_bytes!("../../../public/living-atlas/world.wfa")).unwrap();
        let f = Flight::new().unwrap();
        let request = vec![(0, 3), (1, 3), (2, 3)];
        let old = compile(&a, &f, &request, None).unwrap();
        let cache = Cache {
            root: f.snapshot(),
            requests: request.clone(),
            plan: old.clone(),
        };
        let mut cases = Vec::new();
        for dest in 0..a.destinations().len() {
            cases.push(vec![(0, 3), (1, 3), (dest, 3)]);
        }
        cases.push(vec![(0, 3)]);
        cases.push(vec![(0, 3), (1, 3), (2, 4)]);
        cases.push(vec![(0, 4), (1, 3), (2, 3)]);
        let mut logical = 0;
        let mut avoided = 0;
        for r in &cases {
            let fresh = compile(&a, &f, r, None).unwrap();
            let reused = compile(&a, &f, r, Some(&cache)).unwrap();
            equal(&fresh, &reused);
            logical += fresh.candidate_ticks;
            avoided += reused.reused_candidate_ticks;
        }
        let mut bad = Cache {
            root: cache.root.clone(),
            requests: request.clone(),
            plan: old.clone(),
        };
        bad.plan.trace[1][0] += 1;
        assert!(compile(&a, &f, &request, Some(&bad)).is_none());
        let mut changed = f.clone();
        let pose = changed.pose().unwrap();
        changed.apply(input_command(pose, 0, 0, 0, false)).unwrap();
        let fresh = compile(&a, &changed, &request, None).unwrap();
        let reused = compile(&a, &changed, &request, Some(&cache)).unwrap();
        equal(&fresh, &reused);
        assert_eq!(reused.reused_visits, request.len());
        let mut moved = f.clone();
        let pose = moved.pose().unwrap();
        moved.apply(input_command(pose, 0, 0, 1000, false)).unwrap();
        let cold = compile(&a, &moved, &request, None).unwrap();
        let warm = compile(&a, &moved, &request, Some(&cache)).unwrap();
        equal(&cold, &warm);
        assert_eq!(warm.reused_visits, 0);
        let mut times = [Vec::new(), Vec::new()];
        for trial in 0..12 {
            for mode in [trial % 2, 1 - trial % 2] {
                let t = Instant::now();
                for r in &cases {
                    let _ = std::hint::black_box(
                        compile(&a, &f, r, if mode == 0 { None } else { Some(&cache) }).unwrap(),
                    );
                }
                times[mode].push(t.elapsed().as_secs_f64() * 1000.);
            }
        }
        println!(
            "INCREMENTAL_ATLAS cases={} logical={logical} avoided={avoided} timings_ms={times:?}",
            cases.len()
        );
        assert!(avoided > 0);
    }
}

#[cfg(test)]
mod cache_abi_tests {
    use super::*;
    #[test]
    fn exact_root_and_pack_lifetime() {
        let raw = include_bytes!("../../../public/living-atlas/world.wfa");
        let install = || {
            assert_eq!(wf_atlas_load_begin(raw.len() as i32), 1);
            for (i, b) in raw.iter().enumerate() {
                assert_eq!(wf_atlas_load_byte(i as i32, *b as i32), 1);
            }
            assert_eq!(wf_atlas_install(), 1);
        };
        let preview = || {
            assert_eq!(wf_atlas_program_begin(), 1);
            for i in [0, 1, 2] {
                assert_eq!(wf_atlas_program_add(i, 3), 1);
            }
            assert_eq!(wf_atlas_program_finalize(), 1);
        };
        assert_eq!(crate::wf_init(), 1);
        install();
        let initial = crate::wf_get(10);
        preview();
        let end = wf_atlas_get(2);
        let work = wf_atlas_get(4);
        assert!(work > 0);
        assert_eq!(wf_atlas_get(10), 0);
        preview();
        assert_eq!(wf_atlas_get(2), end);
        assert_eq!(wf_atlas_get(10), work);
        assert_eq!(wf_atlas_get(11), 3);
        assert_eq!(crate::wf_get(10), initial);
        install();
        preview();
        assert_eq!(wf_atlas_get(10), 0);
        assert_eq!(wf_atlas_commit(initial, end), 1);
        assert_eq!(wf_atlas_step(), 1);
        wf_atlas_cancel();
        let current = FLIGHT.with(|f| f.borrow().as_ref().unwrap().clone());
        let cold = ATLAS.with(|a| {
            compile(
                a.borrow().as_ref().unwrap(),
                &current,
                &[(0, 3), (1, 3), (2, 3)],
                None,
            )
            .unwrap()
        });
        preview();
        // A changed initial pose may still reconverge at later legs.
        assert_eq!(wf_atlas_get(2) as u64, cold.end);
        assert_eq!(wf_atlas_get(4) as usize, cold.candidate_ticks);
        assert!(wf_atlas_get(10) > 0);
        assert!(wf_atlas_get(10) < wf_atlas_get(4));
        assert_ne!(crate::wf_get(10), initial);
        assert_eq!(crate::wf_init(), 1);
        install();
        preview();
        assert_eq!(wf_atlas_get(10), 0);
    }
}

#[cfg(test)]
mod solution_graph_tests {
    use super::*;
    #[test]
    fn branches_revisit_and_eviction_exact() {
        let a =
            Atlas::from_bytes(include_bytes!("../../../public/living-atlas/world.wfa")).unwrap();
        let f = Flight::new().unwrap();
        let mut graph = SolutionGraph::new();
        graph.bind(&f).unwrap();
        let plans = [
            vec![(0, 3), (1, 3), (2, 3)],
            vec![(0, 3), (3, 3), (4, 3)],
            vec![(5, 3), (6, 3)],
            vec![(0, 3), (1, 3), (2, 3)],
        ];
        for (i, r) in plans.iter().enumerate() {
            let cold = compile(&a, &f, r, None).unwrap();
            let warm = compile(&a, &f, r, graph.prefix(r).as_ref()).unwrap();
            assert_eq!(cold.commands, warm.commands);
            assert_eq!(cold.trace, warm.trace);
            assert_eq!(cold.visits, warm.visits);
            assert_eq!(cold.end, warm.end);
            assert_eq!(cold.candidate_ticks, warm.candidate_ticks);
            if i == 3 {
                assert_eq!(warm.reused_visits, 3);
                assert_eq!(warm.reused_candidate_ticks, cold.candidate_ticks);
            }
            graph.insert(r, &warm);
        }
        assert_eq!(graph.edges.len(), 7);
        let mut count = 0;
        for dwell in 1..=200 {
            let r = vec![(0, dwell)];
            let p = compile(&a, &f, &r, graph.prefix(&r).as_ref()).unwrap();
            let before = graph.edges.len();
            graph.insert(&r, &p);
            if graph.edges.len() < before {
                count += 1;
            }
            assert!(graph.edges.len() <= GRAPH_NODES && graph.ticks <= GRAPH_TICKS);
        }
        assert!(count > 0);
        let mut changed = f.clone();
        let pose = changed.pose().unwrap();
        changed.apply(input_command(pose, 0, 0, 0, false)).unwrap();
        graph.bind(&changed).unwrap();
        assert!(graph.edges.is_empty());
        assert_eq!(graph.ticks, 0);
    }
}

#[cfg(test)]
mod solution_memory_tests {
    use super::*;
    #[test]
    fn exact_time_translation_and_root_retention() {
        let a =
            Atlas::from_bytes(include_bytes!("../../../public/living-atlas/world.wfa")).unwrap();
        let f = Flight::new().unwrap();
        let r = [(0, 3), (1, 3), (2, 3)];
        let branch = [(0, 3), (3, 3), (4, 3)];
        let mut memory = SolutionMemory::new();
        for requests in [&r, &branch] {
            let p = compile(&a, &f, requests, memory.prefix(&f, requests).as_ref()).unwrap();
            memory.insert(&f, requests, &p).unwrap();
        }
        let mut later = f.clone();
        for _ in 0..19 {
            let p = later.pose().unwrap();
            later.apply(input_command(p, 0, 0, 0, false)).unwrap();
        }
        assert!(same_physical_pose(f.pose().unwrap(), later.pose().unwrap()));
        assert_ne!(f.snapshot(), later.snapshot());
        for root in [&later, &f] {
            for requests in [&r, &branch] {
                let prefix = memory.prefix(root, requests).unwrap();
                let warm = compile(&a, root, requests, Some(&prefix)).unwrap();
                let cold = compile(&a, root, requests, None).unwrap();
                assert_eq!(warm.commands, cold.commands);
                assert_eq!(warm.trace, cold.trace);
                assert_eq!(warm.visits, cold.visits);
                assert_eq!(warm.start, cold.start);
                assert_eq!(warm.end, cold.end);
                assert_eq!(warm.candidate_ticks, cold.candidate_ticks);
                assert_eq!(warm.reused_visits, requests.len());
                memory.insert(root, requests, &warm).unwrap();
            }
        }
        let mut moved = f.clone();
        let p = moved.pose().unwrap();
        moved.apply(input_command(p, 0, 0, 1000, false)).unwrap();
        assert!(memory.prefix(&moved, &r).is_none());
        let mut bad = memory.prefix(&later, &r).unwrap();
        bad.plan.trace[1][0] += 1;
        assert!(compile(&a, &later, &r, Some(&bad)).is_none());
        for _ in 0..9 {
            let p = later.pose().unwrap();
            later.apply(input_command(p, 0, 0, 0, false)).unwrap();
            let warm = compile(&a, &later, &r, memory.prefix(&later, &r).as_ref()).unwrap();
            memory.insert(&later, &r, &warm).unwrap();
            assert!(memory.roots.len() <= MEMORY_ROOTS);
            assert!(memory.roots.iter().map(|g| g.edges.len()).sum::<usize>() <= GRAPH_NODES);
            assert!(memory.roots.iter().map(|g| g.ticks).sum::<usize>() <= GRAPH_TICKS);
        }
        assert!(memory.roots.iter().all(|g| g.root != f.snapshot()));
    }
}

#[cfg(test)]
mod dwell_manifold_tests {
    use super::*;
    #[test]
    fn independently_recompiled_dwell_families() {
        let a =
            Atlas::from_bytes(include_bytes!("../../../public/living-atlas/world.wfa")).unwrap();
        let f = Flight::new().unwrap();
        let initial = [(0, 3), (1, 3), (2, 3)];
        let mut memory = SolutionMemory::new();
        let baseline = compile(&a, &f, &initial, None).unwrap();
        memory.insert(&f, &initial, &baseline).unwrap();
        let mut shifted = f.clone();
        for _ in 0..11 {
            let p = shifted.pose().unwrap();
            shifted.apply(input_command(p, 0, 0, 0, false)).unwrap();
        }
        for root in [&f, &shifted] {
            for dwell in [1, 2, 4, 12, 120, 480] {
                let request = [(0, dwell), (1, 480 - dwell + 1), (2, dwell)];
                let cold = compile(&a, root, &request, None).unwrap();
                let warm =
                    compile(&a, root, &request, memory.prefix(root, &request).as_ref()).unwrap();
                assert_eq!(cold.commands, warm.commands);
                assert_eq!(cold.trace, warm.trace);
                assert_eq!(cold.visits, warm.visits);
                assert_eq!(cold.end, warm.end);
                assert_eq!(cold.candidate_ticks, warm.candidate_ticks);
                assert_eq!(warm.reused_visits, 3);
                assert_eq!(warm.reused_candidate_ticks, cold.candidate_ticks);
                assert_eq!(root.digest(), warm.start);
            }
        }
    }
}

#[cfg(test)]
mod reconvergence_tests {
    use super::*;
    fn world() -> Atlas {
        Atlas::from_bytes(include_bytes!("../../../public/living-atlas/world.wfa")).unwrap()
    }
    fn equal(cold: &Pending, warm: &Pending) {
        assert_eq!(cold.commands, warm.commands);
        assert_eq!(cold.trace, warm.trace);
        assert_eq!(cold.visits, warm.visits);
        assert_eq!(cold.end, warm.end);
        assert_eq!(cold.candidate_ticks, warm.candidate_ticks);
    }
    #[test]
    fn executed_prefix_rejoins_exact_suffix_at_new_tick() {
        let a = world();
        let f = Flight::new().unwrap();
        let request = [(0, 3), (1, 3), (2, 3)];
        let seed = compile(&a, &f, &request, None).unwrap();
        let mut memory = SolutionMemory::new();
        memory.insert(&f, &request, &seed).unwrap();
        for cut in 1..request.len() {
            let mut root = f.clone();
            for &c in &seed.commands[..seed.visits[cut - 1].complete_at] {
                root.apply(c).unwrap();
            }
            for delay in [0, 1, 17, 200] {
                let mut later = root.clone();
                for _ in 0..delay {
                    let p = later.pose().unwrap();
                    later.apply(input_command(p, 0, 0, 0, false)).unwrap();
                }
                for dwell in [1, 17, 480] {
                    let rest = request[cut..]
                        .iter()
                        .map(|r| (r.0, dwell))
                        .collect::<Vec<_>>();
                    assert!(memory.prefix(&later, &rest).is_none());
                    let cold = compile(&a, &later, &rest, None).unwrap();
                    let warm = compile_with_memory(&a, &later, &rest, None, Some(&memory)).unwrap();
                    equal(&cold, &warm);
                    assert_eq!(warm.reused_visits, rest.len());
                    assert_eq!(warm.reused_candidate_ticks, cold.candidate_ticks);
                    assert_eq!(later.digest(), warm.start);
                }
            }
        }
        // Different attitude alone cannot identify the same leg.
        let mut root = f.clone();
        for &c in &seed.commands[..seed.visits[0].complete_at] {
            root.apply(c).unwrap();
        }
        let p = root.pose().unwrap();
        assert!(memory.leg(p, 1, 3).is_some());
        let mut changed = p;
        changed.heading = (changed.heading + 1) % warp_core::ANGLE_UNITS_PER_TURN;
        assert!(memory.leg(changed, 1, 3).is_none());
        let mut changed = p;
        changed.velocity[0] += 1;
        assert!(memory.leg(changed, 1, 3).is_none());
        // A cached trace discrepancy fails before a plan is returned, and does
        // not touch the live root. A cold fallback remains exactly canonical.
        memory.roots[0].edges[1].trace[0][0] += 1;
        let before = root.snapshot();
        assert!(compile_with_memory(&a, &root, &request[1..], None, Some(&memory)).is_none());
        assert_eq!(root.snapshot(), before);
        assert!(compile(&a, &root, &request[1..], None).is_some());
    }
}
