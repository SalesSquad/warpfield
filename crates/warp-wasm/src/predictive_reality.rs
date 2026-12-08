//! Exact in-process predictive cache. Research feature only; never commits live state.
use crate::{Control, Scene, input_command};
use std::collections::HashMap;
use warp_core::{Flight, Pose};

const MAX_BRANCHES: usize = 256;
const MAX_TICKS: usize = 256;
const MAX_CACHE: usize = 65_536;
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Action {
    pub yaw: i32,
    pub pitch: i32,
    pub speed: i32,
    pub boost: bool,
}
impl Action {
    fn control(self) -> Option<Control> {
        Control::new(self.yaw, self.pitch, self.speed, i32::from(self.boost))
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Failure {
    Invalid,
    Physics,
    Blocked,
    Parity,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Future {
    pub poses: Vec<Pose>,
    pub collision: Option<u64>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Work {
    pub physics_misses: u64,
    pub physics_hits: u64,
    pub geometry_misses: u64,
    pub geometry_hits: u64,
    pub evictions: u64,
    pub prefix_reused: u64,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct PoseKey {
    tick: u64,
    position: [i64; 3],
    velocity: [i64; 3],
    heading: i32,
    pitch: i32,
    boost: bool,
}
impl From<Pose> for PoseKey {
    fn from(p: Pose) -> Self {
        Self {
            tick: p.tick,
            position: p.position,
            velocity: p.velocity,
            heading: p.heading,
            pitch: p.pitch,
            boost: p.boost,
        }
    }
}
type PhysicsKey = (PoseKey, Action);
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
struct GeometryKey {
    seed: u32,
    origin: [i64; 3],
    margin: i64,
    from_tick: u64,
    to_tick: u64,
    from: [i64; 3],
    to: [i64; 3],
}
#[derive(Default)]
struct PrefixNode {
    children: Vec<(Action, usize)>,
    leaves: Vec<usize>,
}
fn tree(branches: &[Vec<Action>]) -> Vec<PrefixNode> {
    let mut nodes = vec![PrefixNode::default()];
    for (id, branch) in branches.iter().enumerate() {
        let mut at = 0;
        for &a in branch {
            let next = if let Some((_, n)) = nodes[at].children.iter().find(|(b, _)| *b == a) {
                *n
            } else {
                let n = nodes.len();
                nodes.push(PrefixNode::default());
                nodes[at].children.push((a, n));
                n
            };
            at = next;
        }
        nodes[at].leaves.push(id);
    }
    nodes
}
fn blocked_leaves(
    nodes: &[PrefixNode],
    at: usize,
    poses: &[Pose],
    tick: u64,
    out: &mut [Option<Future>],
) {
    for &id in &nodes[at].leaves {
        out[id] = Some(Future {
            poses: poses.to_vec(),
            collision: Some(tick),
        });
    }
    for &(_, n) in &nodes[at].children {
        blocked_leaves(nodes, n, poses, tick, out);
    }
}
pub struct Predictor {
    physics: HashMap<PhysicsKey, Pose>,
    geometry: HashMap<GeometryKey, bool>,
    capacity: usize,
}
fn validate(scene: Scene, margin: i64, branches: &[Vec<Action>]) -> Result<(), Failure> {
    if Scene::new(scene.seed, scene.origin) != Some(scene)
        || !(0..=8192).contains(&margin)
        || branches.is_empty()
        || branches.len() > MAX_BRANCHES
        || branches
            .iter()
            .any(|b| b.is_empty() || b.len() > MAX_TICKS || b.iter().any(|a| a.control().is_none()))
    {
        return Err(Failure::Invalid);
    }
    Ok(())
}
impl Predictor {
    pub fn new(capacity: usize) -> Result<Self, Failure> {
        if capacity > MAX_CACHE {
            return Err(Failure::Invalid);
        }
        Ok(Self {
            physics: HashMap::new(),
            geometry: HashMap::new(),
            capacity,
        })
    }
    pub fn entries(&self) -> (usize, usize) {
        (self.physics.len(), self.geometry.len())
    }
    pub fn clear(&mut self) {
        self.physics.clear();
        self.geometry.clear()
    }
    fn physical(&mut self, p: Pose, a: Action, w: &mut Work) -> Result<Pose, Failure> {
        let key = (p.into(), a);
        if let Some(q) = self.physics.get(&key) {
            w.physics_hits += 1;
            return Ok(*q);
        }
        w.physics_misses += 1;
        let c = a.control().ok_or(Failure::Invalid)?;
        let q = c.advance(p).ok_or(Failure::Physics)?;
        if self.capacity > 0 {
            if self.physics.len() >= self.capacity {
                w.evictions += self.physics.len() as u64;
                self.physics.clear()
            }
            self.physics.insert(key, q);
        }
        Ok(q)
    }
    fn geometry(&mut self, s: Scene, p: Pose, q: Pose, margin: i64, w: &mut Work) -> bool {
        let key = GeometryKey {
            seed: s.seed,
            origin: s.origin,
            margin,
            from_tick: p.tick,
            to_tick: q.tick,
            from: p.position,
            to: q.position,
        };
        if let Some(&v) = self.geometry.get(&key) {
            w.geometry_hits += 1;
            return v;
        }
        w.geometry_misses += 1;
        let clear = s.clear(p, q, margin);
        if self.capacity > 0 {
            if self.geometry.len() >= self.capacity {
                w.evictions += self.geometry.len() as u64;
                self.geometry.clear()
            }
            self.geometry.insert(key, clear);
        }
        clear
    }
    fn walk(
        &mut self,
        nodes: &[PrefixNode],
        at: usize,
        scene: Scene,
        margin: i64,
        path: &mut Vec<Pose>,
        out: &mut [Option<Future>],
        w: &mut Work,
    ) -> Result<(), Failure> {
        let p = *path.last().ok_or(Failure::Invalid)?;
        for &id in &nodes[at].leaves {
            out[id] = Some(Future {
                poses: path.clone(),
                collision: None,
            });
        }
        for &(a, n) in &nodes[at].children {
            let q = self.physical(p, a, w)?;
            if self.geometry(scene, p, q, margin, w) {
                path.push(q);
                self.walk(nodes, n, scene, margin, path, out, w)?;
                path.pop();
            } else {
                blocked_leaves(nodes, n, path, q.tick, out);
            }
        }
        Ok(())
    }
    /// A failed input is rejected before touching caches. Initial obstruction is
    /// evaluated independently for each scenario; never treat it as a valid path.
    pub fn forecast(
        &mut self,
        initial: &Flight,
        scene: Scene,
        margin: i64,
        branches: &[Vec<Action>],
    ) -> Result<(Vec<Future>, Work), Failure> {
        validate(scene, margin, branches)?;
        let start = initial.pose().map_err(|_| Failure::Invalid)?;
        if start.tick.checked_add(MAX_TICKS as u64).is_none() {
            return Err(Failure::Invalid);
        }
        let mut w = Work::default();
        if !self.geometry(scene, start, start, margin, &mut w) {
            return Err(Failure::Blocked);
        }
        if self.capacity > 0 {
            let nodes = tree(branches);
            let mut out = vec![None; branches.len()];
            self.walk(&nodes, 0, scene, margin, &mut vec![start], &mut out, &mut w)?;
            let out = out
                .into_iter()
                .collect::<Option<Vec<_>>>()
                .ok_or(Failure::Parity)?;
            let logical = out
                .iter()
                .map(|f| f.poses.len() as u64 - 1 + u64::from(f.collision.is_some()))
                .sum::<u64>();
            w.prefix_reused = logical - (w.physics_misses + w.physics_hits);
            return Ok((out, w));
        }
        let mut out = Vec::with_capacity(branches.len());
        for branch in branches {
            let mut p = start;
            let mut poses = vec![start];
            let mut collision = None;
            for &a in branch {
                let q = self.physical(p, a, &mut w)?;
                if !self.geometry(scene, p, q, margin, &mut w) {
                    collision = Some(q.tick);
                    break;
                }
                poses.push(q);
                p = q;
            }
            out.push(Future { poses, collision });
        }
        Ok((out, w))
    }
}
/// Separate full cloned ECS path. No speculative state or cache used. Shares
/// the source's physical integration and moving-sphere predicate intentionally.
pub fn reference(
    initial: &Flight,
    scene: Scene,
    margin: i64,
    branches: &[Vec<Action>],
) -> Result<Vec<Future>, Failure> {
    validate(scene, margin, branches)?;
    let start = initial.pose().map_err(|_| Failure::Invalid)?;
    if start.tick.checked_add(MAX_TICKS as u64).is_none() {
        return Err(Failure::Invalid);
    }
    if !scene.clear(start, start, margin) {
        return Err(Failure::Blocked);
    }
    let mut out = Vec::with_capacity(branches.len());
    for b in branches {
        let mut f = Flight::restore(&initial.snapshot()).map_err(|_| Failure::Invalid)?;
        let mut poses = vec![start];
        let mut collision = None;
        for &a in b {
            let p = f.pose().map_err(|_| Failure::Physics)?;
            let c = input_command(p, a.yaw, a.pitch, a.speed, a.boost);
            let r = f.apply(c).map_err(|_| Failure::Physics)?;
            if !scene.clear(r.before, r.after, margin) {
                collision = Some(r.after.tick);
                break;
            }
            poses.push(r.after)
        }
        out.push(Future { poses, collision });
    }
    Ok(out)
}
pub fn verify(
    initial: &Flight,
    scene: Scene,
    margin: i64,
    branches: &[Vec<Action>],
    future: &[Future],
) -> Result<(), Failure> {
    if reference(initial, scene, margin, branches)? != future {
        return Err(Failure::Parity);
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    use warp_core::InitialState;
    fn a(speed: i32) -> Action {
        Action {
            yaw: 0,
            pitch: 0,
            speed,
            boost: false,
        }
    }
    fn setup() -> (Flight, Scene) {
        (Flight::new().unwrap(), Scene::new(0, [0; 3]).unwrap())
    }
    #[test]
    fn shared_prefix_and_suffix_edit() {
        let (f, s) = setup();
        let before = f.snapshot();
        let mut e = Predictor::new(65536).unwrap();
        let b = vec![vec![a(1000); 24], vec![a(1000); 24]];
        let (v, w) = e.forecast(&f, s, 1024, &b).unwrap();
        verify(&f, s, 1024, &b, &v).unwrap();
        assert_eq!(w.physics_misses, 24);
        assert_eq!(w.physics_hits, 0);
        assert_eq!(w.prefix_reused, 24);
        let mut b2 = b.clone();
        b2[1][23] = a(900);
        let (v2, w2) = e.forecast(&f, s, 1024, &b2).unwrap();
        verify(&f, s, 1024, &b2, &v2).unwrap();
        assert_eq!(w2.physics_misses, 1);
        assert_eq!(v[0], v2[0]);
        assert_ne!(v[1], v2[1]);
        assert_eq!(f.snapshot(), before);
    }
    #[test]
    fn world_margin_and_tick_invalidation() {
        let (f, s) = setup();
        let b = vec![vec![a(500); 12]];
        let mut e = Predictor::new(65536).unwrap();
        let (v, _) = e.forecast(&f, s, 1024, &b).unwrap();
        verify(&f, s, 1024, &b, &v).unwrap();
        for (scene, margin) in [
            (Scene::new(1, [0; 3]).unwrap(), 1024),
            (s, 2048),
            (Scene::new(0, [10000, 0, 0]).unwrap(), 1024),
        ] {
            let (q, w) = e.forecast(&f, scene, margin, &b).unwrap();
            verify(&f, scene, margin, &b, &q).unwrap();
            assert_eq!(w.physics_misses, 0);
            assert_eq!(w.geometry_hits, 0);
            assert_eq!(w.geometry_misses, 13);
        }
        let mut f2 = f.clone();
        f2.apply(input_command(f2.pose().unwrap(), 0, 0, 0, false))
            .unwrap();
        let (q, w) = e.forecast(&f2, s, 1024, &b).unwrap();
        verify(&f2, s, 1024, &b, &q).unwrap();
        assert_eq!(w.physics_misses, 12);
    }
    #[test]
    fn dynamic_obstruction_and_tamper() {
        // Seed 0 moving sphere #8 near [50k,-40k,50k] at tick1.
        let f = Flight::with_state(InitialState {
            position: [30_000, -40_000, 50_000],
            heading: 250000,
            ..Default::default()
        })
        .unwrap();
        let s = Scene::new(0, [0; 3]).unwrap();
        let b = vec![vec![a(4000); 24], vec![a(0); 24]];
        let mut e = Predictor::new(1024).unwrap();
        let (v, _) = e.forecast(&f, s, 1024, &b).unwrap();
        verify(&f, s, 1024, &b, &v).unwrap();
        assert!(v.iter().any(|x| x.collision.is_some()));
        let mut bad = v.clone();
        bad[0].poses[0].position[0] += 1;
        assert_eq!(verify(&f, s, 1024, &b, &bad), Err(Failure::Parity));
    }
    #[test]
    fn bounded_cache_and_atomic_invalid() {
        let (f, s) = setup();
        let b = vec![vec![a(1000); 12]];
        let mut e = Predictor::new(4).unwrap();
        let (v, w) = e.forecast(&f, s, 1024, &b).unwrap();
        verify(&f, s, 1024, &b, &v).unwrap();
        assert!(w.evictions > 0);
        assert!(e.entries().0 <= 4 && e.entries().1 <= 4);
        let before = e.entries();
        assert_eq!(
            e.forecast(&f, s, 1024, &[vec![a(-1)]]),
            Err(Failure::Invalid)
        );
        assert_eq!(e.entries(), before);
        e.clear();
        assert_eq!(e.entries(), (0, 0));
    }
}
