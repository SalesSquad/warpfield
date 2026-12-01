//! Closed-form repeat compilation. Uses the identical rounded target velocity
//! as input_command. Boundary events and changing target vectors use exact
//! scalar steps. Never replaces live Flight receipts.
use crate::{Control, desired_velocity, input_command};
use warp_core::{
    ACCELERATION_LIMIT, ANGLE_UNITS_PER_TURN, PITCH_LIMIT, POSITION_LIMIT, Pose, predict_pose,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Compiled {
    pub end: Pose,
    pub scalar_steps: u32,
    pub compiled_ticks: u32,
}

pub fn scalar_repeat(mut p: Pose, c: Control, n: u32) -> Option<Pose> {
    for _ in 0..n {
        p = predict_pose(p, input_command(p, c.yaw, c.pitch, c.speed, c.boost)).ok()?;
    }
    Some(p)
}

pub fn compile_repeat(p: Pose, c: Control, n: u32) -> Option<Compiled> {
    if Control::new(c.yaw, c.pitch, c.speed, i32::from(c.boost)).is_none()
        || n == 0
        || n > 60_000
        || p.tick.checked_add(u64::from(n)).is_none()
    {
        return None;
    }
    // Validate source and first command through the same authority transition.
    let first = predict_pose(p, input_command(p, c.yaw, c.pitch, c.speed, c.boost)).ok()?;
    let constant = c.speed == 0 || (c.yaw == 0 && (c.pitch == 0 || first.pitch == p.pitch));
    if constant {
        let v = desired_velocity(first.heading, first.pitch, c.speed);
        let count = i64::from(n);
        let a = i64::from(ACCELERATION_LIMIT);
        let mut out = p;
        let mut interior = true;
        for i in 0..3 {
            let from = p.velocity[i];
            let to = v[i];
            let d = (to - from).abs();
            let sign = (to - from).signum();
            // The recurrence is v(k)=v(0)+sign*min(k*a,d).
            // Summing from k=1..n gives an integer arithmetic series + plateau.
            let ramp = count.min(d / a);
            let sum = count * from + sign * (a * ramp * (ramp + 1) / 2 + (count - ramp) * d);
            let travel_bound = count * from.abs().max(to.abs());
            // Conservative guard: no intermediate saturation is possible.
            // If it could be possible, replay exactly instead of assuming it away.
            if p.position[i].abs() + travel_bound > POSITION_LIMIT {
                interior = false;
                break;
            }
            out.position[i] += sum;
            out.velocity[i] = from + sign * (a * count).min(d);
        }
        if interior {
            out.tick += u64::from(n);
            out.heading = (i64::from(p.heading) + i64::from(c.yaw) * count)
                .rem_euclid(i64::from(ANGLE_UNITS_PER_TURN)) as i32;
            out.pitch = (i64::from(p.pitch) + i64::from(c.pitch) * count)
                .clamp(-i64::from(PITCH_LIMIT), i64::from(PITCH_LIMIT))
                as i32;
            out.boost = c.boost;
            return Some(Compiled {
                end: out,
                scalar_steps: 0,
                compiled_ticks: n,
            });
        }
    }
    Some(Compiled {
        end: scalar_repeat(p, c, n)?,
        scalar_steps: n,
        compiled_ticks: 0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use warp_core::{Flight, InitialState, SPEED_LIMIT};
    fn next(s: &mut u64) -> u64 {
        *s ^= *s << 13;
        *s ^= *s >> 7;
        *s ^= *s << 17;
        *s
    }
    #[test]
    fn macro_matches_scalar_across_saturation_turns_and_boundaries() {
        let mut seed = 0x75ef13890abc23d1;
        let mut compiled = 0;
        let mut fallback = 0;
        for i in 0..20_000 {
            let mut initial = InitialState {
                position: std::array::from_fn(|_| (next(&mut seed) % 2_000_001) as i64 - 1_000_000),
                velocity: std::array::from_fn(|_| {
                    (next(&mut seed) % ((2 * SPEED_LIMIT + 1) as u64)) as i64 - SPEED_LIMIT
                }),
                heading: (next(&mut seed) % 1_000_000) as i32,
                pitch: (next(&mut seed) % 500001) as i32 - 250000,
                boost: false,
            };
            if i % 7 == 0 {
                initial.position[i % 3] = if i % 2 == 0 {
                    POSITION_LIMIT - 20
                } else {
                    -POSITION_LIMIT + 20
                }
            }
            if i % 11 == 0 {
                initial.pitch = 250000
            }
            let p = Flight::with_state(initial).unwrap().pose().unwrap();
            let c = Control {
                yaw: if i % 3 == 0 { 13 } else { 0 },
                pitch: if i % 5 == 0 { 50 } else { 0 },
                speed: if i % 4 == 0 {
                    0
                } else {
                    (next(&mut seed) % 8193) as i32
                },
                boost: i % 2 == 0,
            };
            let n = 1 + (next(&mut seed) % 750) as u32;
            let fast = compile_repeat(p, c, n).unwrap();
            assert_eq!(fast.end, scalar_repeat(p, c, n).unwrap());
            compiled += fast.compiled_ticks;
            fallback += fast.scalar_steps;
        }
        assert!(compiled > 1_000_000 && fallback > 1_000_000);
    }
    #[test]
    fn reject_invalid_and_overflow() {
        let mut p = Flight::new().unwrap().pose().unwrap();
        let c = Control {
            yaw: 0,
            pitch: 0,
            speed: 1024,
            boost: false,
        };
        assert!(compile_repeat(p, c, 0).is_none());
        assert!(compile_repeat(p, c, 60001).is_none());
        p.tick = u64::MAX;
        assert!(compile_repeat(p, c, 1).is_none());
    }
}
