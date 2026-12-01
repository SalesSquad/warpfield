#![forbid(unsafe_code)]
use std::collections::VecDeque;

pub const SCALE: i32 = 1024;
pub const HZ: u32 = 60;
pub const MAX_ACTORS: usize = 4096;
pub const MAX_HISTORY: usize = 120;
pub const LIMIT: i32 = 1_000_000;
const SPEED: i32 = 96;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Input {
    pub x: i8,
    pub y: i8,
}
impl Input {
    pub fn delta(self) -> (i32, i32) {
        let a = self.x.clamp(-1, 1) as i32;
        let b = self.y.clamp(-1, 1) as i32;
        let speed = if a != 0 && b != 0 { 68 } else { SPEED };
        (a * speed, b * speed)
    }
    pub fn new(x: i32, y: i32) -> Self {
        Self {
            x: x.clamp(-1, 1) as i8,
            y: y.clamp(-1, 1) as i8,
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    Capacity,
    InputCount,
    TickOverflow,
    HistoryUnavailable,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct World {
    tick: u64,
    // Stable dense actor IDs; structure-of-arrays for sequential access.
    x: Vec<i32>,
    y: Vec<i32>,
}
impl World {
    pub fn new(count: usize) -> Result<Self, Error> {
        if count > MAX_ACTORS {
            return Err(Error::Capacity);
        }
        Ok(Self {
            tick: 0,
            x: vec![0; count],
            y: vec![0; count],
        })
    }
    /// Construct initial state without altering the SIM1 wire format.
    pub fn from_positions(positions: &[(i32, i32)]) -> Result<Self, Error> {
        let mut world = Self::new(positions.len())?;
        if positions
            .iter()
            .any(|&(x, y)| !(-LIMIT..=LIMIT).contains(&x) || !(-LIMIT..=LIMIT).contains(&y))
        {
            return Err(Error::Capacity);
        }
        for (i, &(x, y)) in positions.iter().enumerate() {
            world.x[i] = x;
            world.y[i] = y;
        }
        Ok(world)
    }
    pub fn tick(&self) -> u64 {
        self.tick
    }
    pub fn len(&self) -> usize {
        self.x.len()
    }
    pub fn is_empty(&self) -> bool {
        self.x.is_empty()
    }
    pub fn position(&self, id: usize) -> Option<(i32, i32)> {
        Some((*self.x.get(id)?, *self.y.get(id)?))
    }
    pub fn positions(&self) -> impl Iterator<Item = (i32, i32)> + '_ {
        self.x.iter().copied().zip(self.y.iter().copied())
    }
    pub fn step(&mut self, inputs: &[Input]) -> Result<(), Error> {
        if inputs.len() != self.len() {
            return Err(Error::InputCount);
        }
        let next = self.tick.checked_add(1).ok_or(Error::TickOverflow)?;
        for ((x, y), input) in self.x.iter_mut().zip(&mut self.y).zip(inputs) {
            let (dx, dy) = input.delta();
            *x = (*x + dx).clamp(-LIMIT, LIMIT);
            *y = (*y + dy).clamp(-LIMIT, LIMIT);
        }
        self.tick = next;
        Ok(())
    }
    // Versioned canonical byte encoding, independent of host endian/usize.
    pub fn snapshot(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(16 + self.len() * 8);
        out.extend_from_slice(b"SIM1");
        out.extend_from_slice(&self.tick.to_le_bytes());
        out.extend_from_slice(&(self.len() as u32).to_le_bytes());
        for (x, y) in self.positions() {
            out.extend_from_slice(&x.to_le_bytes());
            out.extend_from_slice(&y.to_le_bytes());
        }
        out
    }
    pub fn restore(bytes: &[u8]) -> Option<Self> {
        if bytes.len() < 16 || &bytes[..4] != b"SIM1" {
            return None;
        }
        let tick = u64::from_le_bytes(bytes[4..12].try_into().ok()?);
        let count = u32::from_le_bytes(bytes[12..16].try_into().ok()?) as usize;
        if count > MAX_ACTORS || bytes.len() != 16 + 8 * count {
            return None;
        }
        let mut w = Self::new(count).ok()?;
        w.tick = tick;
        for (i, c) in bytes[16..].as_chunks::<8>().0.iter().enumerate() {
            let x = i32::from_le_bytes(c[..4].try_into().ok()?);
            let y = i32::from_le_bytes(c[4..].try_into().ok()?);
            if !(-LIMIT..=LIMIT).contains(&x) || !(-LIMIT..=LIMIT).contains(&y) {
                return None;
            }
            w.x[i] = x;
            w.y[i] = y;
        }
        Some(w)
    }
    // Non-cryptographic replay diagnostic only.
    pub fn digest(&self) -> u64 {
        self.snapshot().iter().fold(0xcbf29ce484222325, |h, b| {
            (h ^ u64::from(*b)).wrapping_mul(0x100000001b3)
        })
    }
}
#[derive(Clone)]
struct Frame {
    before: World,
    input: Vec<Input>,
}
pub struct Timeline {
    world: World,
    frames: VecDeque<Frame>,
    capacity: usize,
}
impl Timeline {
    pub fn new(world: World, capacity: usize) -> Result<Self, Error> {
        if capacity > MAX_HISTORY {
            return Err(Error::Capacity);
        }
        Ok(Self {
            world,
            frames: VecDeque::with_capacity(capacity),
            capacity,
        })
    }
    pub fn world(&self) -> &World {
        &self.world
    }
    pub fn advance(&mut self, input: &[Input]) -> Result<(), Error> {
        let before = self.world.clone();
        self.world.step(input)?;
        if self.capacity != 0 {
            if self.frames.len() == self.capacity {
                self.frames.pop_front();
            }
            self.frames.push_back(Frame {
                before,
                input: input.to_vec(),
            });
        }
        Ok(())
    }
    // Correct a historical input and resimulate. Commit only on success.
    pub fn correct(&mut self, tick: u64, input: &[Input]) -> Result<(), Error> {
        if input.len() != self.world.len() {
            return Err(Error::InputCount);
        }
        let index = self
            .frames
            .iter()
            .position(|f| f.before.tick() == tick)
            .ok_or(Error::HistoryUnavailable)?;
        let mut replay = self.frames[index].before.clone();
        let mut replacement = Vec::with_capacity(self.frames.len() - index);
        for (i, frame) in self.frames.iter().enumerate().skip(index) {
            let inputs = if i == index { input } else { &frame.input };
            let before = replay.clone();
            replay.step(inputs)?;
            replacement.push(Frame {
                before,
                input: inputs.to_vec(),
            });
        }
        self.frames.truncate(index);
        self.frames.extend(replacement);
        self.world = replay;
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn deterministic() {
        let mut a = World::new(2).unwrap();
        let mut b = a.clone();
        for i in 0..1000 {
            let v = [Input::new(i % 3 - 1, 1), Input::new(-1, 0)];
            a.step(&v).unwrap();
            b.step(&v).unwrap();
        }
        assert_eq!(a.snapshot(), b.snapshot());
        assert_eq!(a.digest(), b.digest());
    }
    #[test]
    fn invalid_input_atomic() {
        let mut w = World::new(2).unwrap();
        let before = w.clone();
        assert_eq!(w.step(&[]), Err(Error::InputCount));
        assert_eq!(w, before);
    }
    #[test]
    fn snapshot_validation() {
        let mut w = World::new(1).unwrap();
        w.step(&[Input::new(-1, 1)]).unwrap();
        let b = w.snapshot();
        assert_eq!(World::restore(&b), Some(w));
        for n in 0..b.len() {
            assert!(World::restore(&b[..n]).is_none());
        }
        let mut bad = b.clone();
        bad[16..20].copy_from_slice(&i32::MAX.to_le_bytes());
        assert!(World::restore(&bad).is_none());
    }
    #[test]
    fn correction_matches_clean_run() {
        let mut t = Timeline::new(World::new(1).unwrap(), 10).unwrap();
        let mut clean = World::new(1).unwrap();
        for i in 0..10 {
            t.advance(&[Input::new(1, 0)]).unwrap();
            clean
                .step(&[Input::new(if i == 4 { -1 } else { 1 }, 0)])
                .unwrap();
        }
        t.correct(4, &[Input::new(-1, 0)]).unwrap();
        assert_eq!(t.world(), &clean);
        t.correct(4, &[Input::new(-1, 0)]).unwrap();
        assert_eq!(t.world(), &clean);
    }
    #[test]
    fn history_bounded() {
        let mut t = Timeline::new(World::new(1).unwrap(), 2).unwrap();
        for _ in 0..3 {
            t.advance(&[Input::default()]).unwrap();
        }
        let h = t.world().digest();
        assert_eq!(
            t.correct(0, &[Input::new(1, 0)]),
            Err(Error::HistoryUnavailable)
        );
        assert_eq!(t.world().digest(), h);
    }
    #[test]
    fn capacity_and_bounds() {
        assert_eq!(World::new(MAX_ACTORS + 1), Err(Error::Capacity));
        let mut w = World::new(1).unwrap();
        for _ in 0..12000 {
            w.step(&[Input { x: 127, y: 0 }]).unwrap();
        }
        assert_eq!(w.position(0), Some((LIMIT, 0)));
        assert_eq!(w.position(1), None);
    }
    #[test]
    fn tick_overflow_atomic() {
        let mut b = World::new(1).unwrap().snapshot();
        b[4..12].copy_from_slice(&u64::MAX.to_le_bytes());
        let mut w = World::restore(&b).unwrap();
        assert_eq!(w.step(&[Input::new(1, 0)]), Err(Error::TickOverflow));
        assert_eq!(w.snapshot(), b);
    }
}
