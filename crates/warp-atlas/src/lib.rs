#![forbid(unsafe_code)]
//! Portable atlas-to-flight planning adapter, not a second flight authority.
//! All geometry is a conservative proxy imported from an explicitly bound asset.
//! Plans are proposals. Verify full authoritative trajectories before use.

use std::cmp::{Ordering, Reverse};
use std::collections::{BTreeSet, BinaryHeap};
use std::fmt;

pub const LIMIT: i64 = 1_000_000_000_000;
pub const MAX_CLEARANCE: i64 = 1_000_000_000;
pub const MAX_POINTS: usize = 4096;
pub const MAX_VISIBILITY_POINTS: usize = 256;
pub const MAX_BOXES: usize = 200_000;
pub const MAX_LINKS: usize = 200_000;
pub const MAX_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_TRACE: usize = 20_001;
pub const MAX_PROXY_TESTS: u64 = 10_000_000;
pub const MAX_BROAD_NODES: u64 = 20_000_000;
pub type Point = [i64; 3];

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    Format(&'static str),
    Bounds(&'static str),
    Identity,
    UnknownDestination,
    BlockedEndpoint,
    Unreachable,
    Collision { tick: u64 },
    Trace(&'static str),
}
impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{self:?}")
    }
}
impl std::error::Error for Error {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Identity {
    pub source_revision: [u8; 20],
    pub geometry_sha256: [u8; 32],
    pub mapping_sha256: [u8; 32],
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Aabb {
    pub min: Point,
    pub max: Point,
}
impl Aabb {
    pub fn new(min: Point, max: Point) -> Result<Self, Error> {
        validate_point(min)?;
        validate_point(max)?;
        if (0..3).any(|i| min[i] > max[i]) {
            return Err(Error::Bounds("inverted proxy"));
        }
        Ok(Self { min, max })
    }
    fn union(self, b: Self) -> Self {
        Self {
            min: std::array::from_fn(|i| self.min[i].min(b.min[i])),
            max: std::array::from_fn(|i| self.max[i].max(b.max[i])),
        }
    }
    fn center2(self, axis: usize) -> i64 {
        self.min[axis] + self.max[axis]
    }
}
fn validate_point(p: Point) -> Result<(), Error> {
    if p.iter().any(|v| !(-LIMIT..=LIMIT).contains(v)) {
        Err(Error::Bounds("position"))
    } else {
        Ok(())
    }
}
fn validate_clearance(r: i64) -> Result<(), Error> {
    if !(0..=MAX_CLEARANCE).contains(&r) {
        Err(Error::Bounds("clearance"))
    } else {
        Ok(())
    }
}
// Exact rational slab intersection, all denominators positive, no division.
// Products bounded by ~4e24 under the coordinate contract, well inside i128.
#[derive(Clone, Copy)]
struct Fraction {
    n: i128,
    d: i128,
}
impl Fraction {
    fn cmp(self, other: Self) -> Ordering {
        (self.n * other.d).cmp(&(other.n * self.d))
    }
}
fn intersects(a: Point, b: Point, bb: Aabb, r: i64) -> bool {
    let mut lo = Fraction { n: 0, d: 1 };
    let mut hi = Fraction { n: 1, d: 1 };
    for i in 0..3 {
        let l = i128::from(bb.min[i]) - i128::from(r);
        let h = i128::from(bb.max[i]) + i128::from(r);
        let p = i128::from(a[i]);
        let d = i128::from(b[i]) - p;
        if d == 0 {
            if p < l || p > h {
                return false;
            }
            continue;
        }
        let (u, v) = if d > 0 {
            (Fraction { n: l - p, d }, Fraction { n: h - p, d })
        } else {
            (Fraction { n: p - h, d: -d }, Fraction { n: p - l, d: -d })
        };
        if u.cmp(lo) == Ordering::Greater {
            lo = u;
        }
        if v.cmp(hi) == Ordering::Less {
            hi = v;
        }
        if lo.cmp(hi) == Ordering::Greater {
            return false;
        }
    }
    true // touching is collision
}
pub fn segment_hits_proxy(a: Point, b: Point, bb: Aabb, r: i64) -> Result<bool, Error> {
    validate_point(a)?;
    validate_point(b)?;
    validate_clearance(r)?;
    Aabb::new(bb.min, bb.max)?;
    Ok(intersects(a, b, bb, r))
}
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct QueryStats {
    pub broad_nodes: u64,
    pub proxy_tests: u64,
}
impl QueryStats {
    pub fn check_budget(&self) -> Result<(), Error> {
        if self.proxy_tests > MAX_PROXY_TESTS || self.broad_nodes > MAX_BROAD_NODES {
            Err(Error::Bounds("query work budget"))
        } else {
            Ok(())
        }
    }
}
#[derive(Debug, Clone)]
enum Node {
    Leaf {
        bb: Aabb,
        items: Vec<usize>,
    },
    Branch {
        bb: Aabb,
        left: Box<Node>,
        right: Box<Node>,
    },
}
impl Node {
    fn build(boxes: &[Aabb], mut ids: Vec<usize>) -> Self {
        let bb = ids
            .iter()
            .map(|&i| boxes[i])
            .reduce(Aabb::union)
            .expect("nonempty BVH");
        if ids.len() <= 8 {
            return Self::Leaf { bb, items: ids };
        }
        let axis = (0..3).max_by_key(|&i| bb.max[i] - bb.min[i]).unwrap();
        ids.sort_unstable_by_key(|&i| (boxes[i].center2(axis), i));
        let right = ids.split_off(ids.len() / 2);
        Self::Branch {
            bb,
            left: Box::new(Self::build(boxes, ids)),
            right: Box::new(Self::build(boxes, right)),
        }
    }
    fn hits(&self, boxes: &[Aabb], a: Point, b: Point, r: i64, stats: &mut QueryStats) -> bool {
        stats.broad_nodes += 1;
        match self {
            Self::Leaf { bb, items } => {
                if !intersects(a, b, *bb, r) {
                    return false;
                }
                items.iter().any(|&i| {
                    stats.proxy_tests += 1;
                    intersects(a, b, boxes[i], r)
                })
            }
            Self::Branch { bb, left, right } => {
                intersects(a, b, *bb, r)
                    && (left.hits(boxes, a, b, r, stats) || right.hits(boxes, a, b, r, stats))
            }
        }
    }
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Destination {
    pub id: String,
    pub label: String,
    pub position: Point,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LinkPolicy {
    Authored,
    Visibility,
}
#[derive(Debug)]
pub struct Atlas {
    identity: Identity,
    destinations: Vec<Destination>,
    boxes: Vec<Aabb>,
    links: Vec<(usize, usize)>,
    policy: LinkPolicy,
    bvh: Option<Node>,
}
fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id.as_bytes()[0].is_ascii_lowercase()
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}
impl Atlas {
    pub fn new(
        identity: Identity,
        destinations: Vec<Destination>,
        boxes: Vec<Aabb>,
        links: Vec<(usize, usize)>,
        policy: LinkPolicy,
    ) -> Result<Self, Error> {
        if destinations.is_empty()
            || destinations.len() > MAX_POINTS
            || boxes.len() > MAX_BOXES
            || links.len() > MAX_LINKS
        {
            return Err(Error::Bounds("atlas size"));
        }
        if policy == LinkPolicy::Visibility
            && (destinations.len() > MAX_VISIBILITY_POINTS || !links.is_empty())
        {
            return Err(Error::Bounds("visibility graph"));
        }
        let mut previous: Option<&str> = None;
        let mut unique_positions = BTreeSet::new();
        for d in &destinations {
            validate_point(d.position)?;
            if !unique_positions.insert(d.position) {
                return Err(Error::Format("duplicate destination position"));
            }
            if !valid_id(&d.id)
                || d.label.is_empty()
                || d.label.len() > 256
                || d.label.chars().any(char::is_control)
                || previous.is_some_and(|p| p >= d.id.as_str())
            {
                return Err(Error::Format("destination id/order/label"));
            }
            previous = Some(&d.id);
        }
        for b in &boxes {
            Aabb::new(b.min, b.max)?;
        }
        let mut last = None;
        for &(i, j) in &links {
            if i >= j || j >= destinations.len() || last.is_some_and(|p| p >= (i, j)) {
                return Err(Error::Format("link index/order"));
            }
            last = Some((i, j));
        }
        let bvh = if boxes.is_empty() {
            None
        } else {
            Some(Node::build(&boxes, (0..boxes.len()).collect()))
        };
        Ok(Self {
            identity,
            destinations,
            boxes,
            links,
            policy,
            bvh,
        })
    }
    pub fn identity(&self) -> Identity {
        self.identity
    }
    pub fn destinations(&self) -> &[Destination] {
        &self.destinations
    }
    pub fn obstacle_count(&self) -> usize {
        self.boxes.len()
    }
    pub fn policy(&self) -> LinkPolicy {
        self.policy
    }
    pub fn from_bytes(raw: &[u8]) -> Result<Self, Error> {
        if raw.len() > MAX_BYTES {
            return Err(Error::Bounds("pack bytes"));
        }
        let mut r = Reader { bytes: raw, at: 0 };
        if r.take(4)? != b"WFA1" {
            return Err(Error::Format("magic"));
        }
        if r.u16()? != 1 {
            return Err(Error::Format("version"));
        }
        let policy = match r.u16()? {
            0 => LinkPolicy::Authored,
            1 => LinkPolicy::Visibility,
            _ => return Err(Error::Format("link policy")),
        };
        let identity = Identity {
            source_revision: r.array()?,
            geometry_sha256: r.array()?,
            mapping_sha256: r.array()?,
        };
        let n = r.u32()? as usize;
        let m = r.u32()? as usize;
        let e = r.u32()? as usize;
        if n == 0 || n > MAX_POINTS || m > MAX_BOXES || e > MAX_LINKS {
            return Err(Error::Bounds("counts"));
        }
        if policy == LinkPolicy::Visibility && (n > MAX_VISIBILITY_POINTS || e != 0) {
            return Err(Error::Bounds("visibility counts"));
        }
        let mut destinations = Vec::with_capacity(n);
        for _ in 0..n {
            let id = r.string(64)?;
            let label = r.string(256)?;
            let position = r.point()?;
            destinations.push(Destination {
                id,
                label,
                position,
            });
        }
        let mut boxes = Vec::with_capacity(m);
        for _ in 0..m {
            boxes.push(Aabb::new(r.point()?, r.point()?)?);
        }
        let mut links = Vec::with_capacity(e);
        for _ in 0..e {
            links.push((r.u32()? as usize, r.u32()? as usize));
        }
        if r.at != raw.len() {
            return Err(Error::Format("trailing bytes"));
        }
        Self::new(identity, destinations, boxes, links, policy)
    }
    pub fn collides(
        &self,
        a: Point,
        b: Point,
        clearance: i64,
        stats: &mut QueryStats,
    ) -> Result<bool, Error> {
        validate_point(a)?;
        validate_point(b)?;
        validate_clearance(clearance)?;
        let result = self.hits(a, b, clearance, stats);
        stats.check_budget()?;
        Ok(result)
    }
    fn hits(&self, a: Point, b: Point, r: i64, stats: &mut QueryStats) -> bool {
        self.bvh
            .as_ref()
            .is_some_and(|n| n.hits(&self.boxes, a, b, r, stats))
    }
    pub fn collides_linear(
        &self,
        a: Point,
        b: Point,
        r: i64,
        stats: &mut QueryStats,
    ) -> Result<bool, Error> {
        validate_point(a)?;
        validate_point(b)?;
        validate_clearance(r)?;
        Ok(self.boxes.iter().any(|bb| {
            stats.proxy_tests += 1;
            intersects(a, b, *bb, r)
        }))
    }
    /// A* over declared navigation points and directed start connectors. No
    /// hidden free-space shortcut in authored-link mode. Goal can be any named point.
    /// Every graph edge is checked against the declared proxies before relaxation.
    pub fn plan(&self, start: Point, goal_id: &str, clearance: i64) -> Result<Route, Error> {
        validate_point(start)?;
        validate_clearance(clearance)?;
        let n = self.destinations.len();
        let source = n;
        let goal = self
            .destinations
            .binary_search_by(|d| d.id.as_str().cmp(goal_id))
            .map_err(|_| Error::UnknownDestination)?;
        let gp = self.destinations[goal].position;
        let mut stats = QueryStats::default();
        if self.hits(start, start, clearance, &mut stats)
            || self.hits(gp, gp, clearance, &mut stats)
        {
            return Err(Error::BlockedEndpoint);
        }
        if start == gp {
            return Ok(Route {
                identity: self.identity,
                goal_id: goal_id.into(),
                clearance,
                waypoints: vec![start],
                length_units: 0,
                expanded: 0,
                stats,
            });
        }
        let positions = self
            .destinations
            .iter()
            .map(|d| d.position)
            .chain([start])
            .collect::<Vec<_>>();
        let mut graph = vec![Vec::<usize>::new(); n];
        if self.policy == LinkPolicy::Authored {
            for &(i, j) in &self.links {
                graph[i].push(j);
                graph[j].push(i);
            }
        }
        let mut dist = vec![u64::MAX; n + 1];
        let mut prev = vec![usize::MAX; n + 1];
        let mut q = BinaryHeap::new();
        let mut expanded = 0;
        let mut settled = vec![false; n + 1];
        dist[source] = 0;
        q.push(Reverse((distance(start, gp), 0u64, source)));
        while let Some(Reverse((_f, g, i))) = q.pop() {
            if g != dist[i] || settled[i] {
                continue;
            }
            settled[i] = true;
            expanded += 1;
            if i == goal {
                break;
            }
            // In authored mode, an exact authored start point uses its declared
            // adjacency. Other current poses may enter via any visible point;
            // from then on only authored links are allowed.
            let candidates: Vec<usize> = if i == source {
                if self.policy == LinkPolicy::Authored {
                    let same = self
                        .destinations
                        .iter()
                        .enumerate()
                        .filter(|(_, d)| d.position == start)
                        .map(|(j, _)| j)
                        .collect::<Vec<_>>();
                    if same.is_empty() {
                        (0..n).collect()
                    } else {
                        same
                    }
                } else {
                    (0..n).collect()
                }
            } else if self.policy == LinkPolicy::Authored {
                graph[i].clone()
            } else {
                (0..n).filter(|&j| j != i).collect()
            };
            for j in candidates {
                stats.check_budget()?;
                if settled[j] {
                    continue;
                }
                let w = distance(positions[i], positions[j]);
                let next = g.checked_add(w).ok_or(Error::Bounds("route cost"))?;
                if next >= dist[j] || self.hits(positions[i], positions[j], clearance, &mut stats) {
                    continue;
                }
                dist[j] = next;
                prev[j] = i;
                q.push(Reverse((
                    next.checked_add(distance(positions[j], gp))
                        .ok_or(Error::Bounds("A* cost"))?,
                    next,
                    j,
                )));
            }
        }
        stats.check_budget()?;
        if dist[goal] == u64::MAX {
            return Err(Error::Unreachable);
        }
        let mut path = vec![positions[goal]];
        let mut i = goal;
        while i != source {
            i = prev[i];
            if i == usize::MAX || path.len() > n + 1 {
                return Err(Error::Trace("predecessor"));
            }
            path.push(positions[i]);
        }
        path.reverse();
        path.dedup();
        let route = Route {
            identity: self.identity,
            goal_id: goal_id.into(),
            clearance,
            waypoints: path,
            length_units: dist[goal],
            expanded,
            stats,
        };
        self.verify_route(&route)?;
        Ok(route)
    }
    pub fn verify_route(&self, route: &Route) -> Result<(), Error> {
        if route.identity != self.identity {
            return Err(Error::Identity);
        }
        validate_clearance(route.clearance)?;
        if route.waypoints.is_empty() || route.waypoints.len() > MAX_POINTS + 1 {
            return Err(Error::Bounds("route waypoints"));
        }
        let goal = self
            .destinations
            .binary_search_by(|d| d.id.as_str().cmp(&route.goal_id))
            .map_err(|_| Error::UnknownDestination)?;
        if route.waypoints.last() != Some(&self.destinations[goal].position) {
            return Err(Error::Trace("goal mismatch"));
        }
        for p in route.waypoints.iter().skip(1) {
            if !self.destinations.iter().any(|d| d.position == *p) {
                return Err(Error::Trace("undeclared waypoint"));
            }
        }
        if route.waypoints.windows(2).any(|w| w[0] == w[1]) {
            return Err(Error::Trace("duplicate consecutive waypoint"));
        }
        // Geometry alone cannot validate a forged authored graph route. Verify
        // that all interior waypoints and all post-entry edges are declared.
        if self.policy == LinkPolicy::Authored {
            let mut possible: BTreeSet<usize> = self
                .destinations
                .iter()
                .enumerate()
                .filter(|(_, d)| d.position == route.waypoints[0])
                .map(|(i, _)| i)
                .collect();
            let mut entered = !possible.is_empty();
            for p in route.waypoints.iter().skip(1) {
                let matches = self
                    .destinations
                    .iter()
                    .enumerate()
                    .filter(|(_, d)| d.position == *p)
                    .map(|(i, _)| i)
                    .collect::<BTreeSet<_>>();
                if matches.is_empty() {
                    return Err(Error::Trace("undeclared waypoint"));
                }
                if entered {
                    possible = matches
                        .into_iter()
                        .filter(|&j| {
                            possible.iter().any(|&i| {
                                i == j || self.links.binary_search(&(i.min(j), i.max(j))).is_ok()
                            })
                        })
                        .collect();
                } else {
                    possible = matches;
                    entered = true;
                }
                if possible.is_empty() {
                    return Err(Error::Trace("undeclared authored link"));
                }
            }
            if !possible.contains(&goal) {
                return Err(Error::Trace("authored goal identity"));
            }
        }
        let mut length = 0u64;
        let mut stats = QueryStats::default();
        for &p in &route.waypoints {
            stats.check_budget()?;
            validate_point(p)?;
            if self.hits(p, p, route.clearance, &mut stats) {
                return Err(Error::BlockedEndpoint);
            }
        }
        for w in route.waypoints.windows(2) {
            stats.check_budget()?;
            if self.hits(w[0], w[1], route.clearance, &mut stats) {
                return Err(Error::Trace("blocked route edge"));
            }
            length = length
                .checked_add(distance(w[0], w[1]))
                .ok_or(Error::Bounds("route length"))?;
        }
        stats.check_budget()?;
        if length != route.length_units {
            return Err(Error::Trace("route length mismatch"));
        }
        Ok(())
    }
    /// Validate every consecutive authoritative tick segment, not sampled UI
    /// preview points. Does not authenticate a trace by itself: callers must
    /// independently replay Flight commands before using this certificate.
    pub fn verify_trace(
        &self,
        route: &Route,
        trace: &[TracePoint],
        tolerance: i64,
    ) -> Result<TraceReport, Error> {
        self.verify_route(route)?;
        if trace.is_empty() || trace.len() > MAX_TRACE || !(0..=MAX_CLEARANCE).contains(&tolerance)
        {
            return Err(Error::Bounds("trace/tolerance"));
        }
        if trace[0].position != route.waypoints[0] {
            return Err(Error::Trace("start mismatch"));
        }
        let mut stats = QueryStats::default();
        let mut visited = 0;
        for (i, t) in trace.iter().enumerate() {
            stats.check_budget()?;
            if t.tick == 0 {
                return Err(Error::Trace("invalid genesis tick"));
            }
            validate_point(t.position)?;
            if i > 0 {
                let p = &trace[i - 1];
                if p.tick.checked_add(1) != Some(t.tick) {
                    return Err(Error::Trace("nonconsecutive tick"));
                }
                if self.hits(p.position, t.position, route.clearance, &mut stats) {
                    return Err(Error::Collision { tick: t.tick });
                }
            } else if self.hits(t.position, t.position, route.clearance, &mut stats) {
                return Err(Error::Collision { tick: t.tick });
            }
            // Do not skip multiple distinct waypoints merely because tolerance
            // balls overlap. A tick may certify at most one waypoint arrival.
            if visited < route.waypoints.len()
                && squared_distance(t.position, route.waypoints[visited])
                    <= (tolerance as u128) * (tolerance as u128)
            {
                visited += 1;
            }
        }
        stats.check_budget()?;
        let last = trace.last().unwrap();
        if visited != route.waypoints.len()
            || squared_distance(last.position, *route.waypoints.last().unwrap())
                > (tolerance as u128) * (tolerance as u128)
        {
            return Err(Error::Trace("incomplete route"));
        }
        Ok(TraceReport {
            start_tick: trace[0].tick,
            end_tick: last.tick,
            segments: trace.len() - 1,
            visited,
            stats,
        })
    }
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Route {
    pub identity: Identity,
    pub goal_id: String,
    pub clearance: i64,
    pub waypoints: Vec<Point>,
    pub length_units: u64,
    pub expanded: usize,
    pub stats: QueryStats,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TracePoint {
    pub tick: u64,
    pub position: Point,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TraceReport {
    pub start_tick: u64,
    pub end_tick: u64,
    pub segments: usize,
    pub visited: usize,
    pub stats: QueryStats,
}
fn squared_distance(a: Point, b: Point) -> u128 {
    (0..3)
        .map(|i| {
            let v = i128::from(a[i]) - i128::from(b[i]);
            (v * v) as u128
        })
        .sum()
}
fn distance(a: Point, b: Point) -> u64 {
    let d = squared_distance(a, b);
    let root = d.isqrt();
    (root + u128::from(root * root != d)) as u64
}
struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}
impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], Error> {
        let end = self
            .at
            .checked_add(n)
            .ok_or(Error::Format("length overflow"))?;
        let v = self
            .bytes
            .get(self.at..end)
            .ok_or(Error::Format("truncated"))?;
        self.at = end;
        Ok(v)
    }
    fn array<const N: usize>(&mut self) -> Result<[u8; N], Error> {
        self.take(N)?.try_into().map_err(|_| Error::Format("array"))
    }
    fn u16(&mut self) -> Result<u16, Error> {
        Ok(u16::from_le_bytes(self.array()?))
    }
    fn u32(&mut self) -> Result<u32, Error> {
        Ok(u32::from_le_bytes(self.array()?))
    }
    fn i64(&mut self) -> Result<i64, Error> {
        Ok(i64::from_le_bytes(self.array()?))
    }
    fn point(&mut self) -> Result<Point, Error> {
        let p = [self.i64()?, self.i64()?, self.i64()?];
        validate_point(p)?;
        Ok(p)
    }
    fn string(&mut self, max: usize) -> Result<String, Error> {
        let n = self.u16()? as usize;
        if n == 0 || n > max {
            return Err(Error::Format("string length"));
        }
        String::from_utf8(self.take(n)?.to_vec()).map_err(|_| Error::Format("utf8"))
    }
}
