//! Fixed-tick, integer spatial simulation. No renderer or model dependency.
pub const LIMIT: i64 = 1_000_000_000_000;
pub const MAX_SPEED: i64 = 100_000;
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct State {
    pub tick: u64,
    pub position: [i64; 3],
    pub velocity: [i64; 3],
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Command {
    pub expected_tick: u64,
    pub acceleration: [i32; 3],
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error { StaleTick, InvalidAcceleration, InvalidState, TickOverflow }
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Receipt { pub before: State, pub after: State, pub command: Command }
impl State {
    pub fn step(&mut self, command: Command) -> Result<Receipt, Error> {
        if command.expected_tick != self.tick { return Err(Error::StaleTick); }
        if command.acceleration.iter().any(|&a| !(-1000..=1000).contains(&a)) {
            return Err(Error::InvalidAcceleration);
        }
        if self.position.iter().any(|p| !(-LIMIT..=LIMIT).contains(p)) ||
           self.velocity.iter().any(|v| !(-MAX_SPEED..=MAX_SPEED).contains(v)) {
            return Err(Error::InvalidState);
        }
        let before = *self;
        let mut next = before;
        next.tick = next.tick.checked_add(1).ok_or(Error::TickOverflow)?;
        for i in 0..3 {
            next.velocity[i] = (next.velocity[i] + i64::from(command.acceleration[i])).clamp(-MAX_SPEED, MAX_SPEED);
            let p = next.position[i] + next.velocity[i];
            next.position[i] = p.clamp(-LIMIT, LIMIT);
            if p != next.position[i] { next.velocity[i] = 0; }
        }
        *self = next;
        Ok(Receipt { before, after: next, command })
    }
}
pub fn replay(initial: State, commands: &[Command]) -> Result<State, Error> {
    let mut state = initial;
    for &command in commands { state.step(command)?; }
    Ok(state)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn deterministic_replay() {
        let commands: Vec<_> = (0..10000).map(|t| Command {
            expected_tick: t, acceleration: [(t % 19) as i32 - 9, 3, -7]
        }).collect();
        let mut live = State::default();
        for &c in &commands { let r = live.step(c).unwrap(); assert_eq!(r.after, live); }
        assert_eq!(live, replay(State::default(), &commands).unwrap());
    }
    #[test] fn rejection_is_atomic() {
        let mut s = State::default();
        assert_eq!(s.step(Command { expected_tick: 1, acceleration: [0;3] }), Err(Error::StaleTick));
        assert_eq!(s.step(Command { expected_tick: 0, acceleration: [1001,0,0] }), Err(Error::InvalidAcceleration));
        assert_eq!(s, State::default());
    }
    #[test] fn boundary_stops_velocity() {
        let mut s = State { position: [LIMIT,0,0], ..State::default() };
        s.step(Command { expected_tick: 0, acceleration: [1,0,0] }).unwrap();
        assert_eq!(s.position[0], LIMIT); assert_eq!(s.velocity[0], 0);
    }
    #[test] fn overflow_is_atomic() {
        let mut s = State { tick: u64::MAX, ..State::default() };
        let before = s;
        assert_eq!(s.step(Command { expected_tick: u64::MAX, acceleration: [0;3] }), Err(Error::TickOverflow));
        assert_eq!(s,before);
    }
}
