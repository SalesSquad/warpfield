//! Scalar WASM ABI for the source-pinned Rust flight authority. No raw pointers.
//! All externally visible physical state comes from accepted Flight receipts.
use std::cell::RefCell;
pub mod atlas_binding;
pub mod atlas_runtime;
mod counterfactual;
mod macros;
mod world_program;
#[path = "../../../vendor/world-engine/dependency.rs"]
mod survey_dependency;
pub mod survey_schedule;
#[cfg(feature = "predictive-research")]
pub mod predictive_reality;
pub use atlas_runtime::*;
pub use counterfactual::*;
pub use macros::{compile_repeat, scalar_repeat};
use warp_core::{
    ACCELERATION_LIMIT, ANGLE_UNITS_PER_TURN, Flight, FlightCommand, PITCH_LIMIT, Pose,
};
pub use world_program::*;
const SCALE: f64 = 1024.0;
const TAU: f64 = std::f64::consts::TAU;
const MAX_TURN: i32 = 4096;
const MAX_TARGET: i32 = 8_192;
thread_local! { static FLIGHT: RefCell<Option<Flight>> = const { RefCell::new(None) }; }
pub(crate) fn desired_velocity(heading: i32, pitch: i32, speed: i32) -> [i64; 3] {
    let h = f64::from(heading) * TAU / f64::from(ANGLE_UNITS_PER_TURN);
    let v = f64::from(pitch) * TAU / f64::from(ANGLE_UNITS_PER_TURN);
    let speed = f64::from(speed);
    [
        h.sin() * v.cos() * speed,
        v.sin() * speed,
        -h.cos() * v.cos() * speed,
    ]
    .map(|x| x.round() as i64)
}
pub fn input_command(p: Pose, yaw: i32, pitch: i32, speed: i32, boost: bool) -> FlightCommand {
    let h = (p.heading + yaw).rem_euclid(ANGLE_UNITS_PER_TURN);
    let v = (p.pitch + pitch).clamp(-PITCH_LIMIT, PITCH_LIMIT);
    let desired = desired_velocity(h, v, speed);
    let acceleration = std::array::from_fn(|i| {
        (desired[i] - p.velocity[i]).clamp(
            -i64::from(ACCELERATION_LIMIT),
            i64::from(ACCELERATION_LIMIT),
        ) as i32
    });
    FlightCommand {
        command_id: u128::from(p.tick),
        expected_tick: p.tick,
        acceleration,
        yaw_delta: yaw,
        pitch_delta: pitch,
        boost,
    }
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_init() -> i32 {
    world_program::world_reset();
    atlas_runtime::reset();
    wf_clear_branches();
    FLIGHT.with(|cell| match Flight::new() {
        Ok(flight) => {
            *cell.borrow_mut() = Some(flight);
            1
        }
        Err(_) => 0,
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_step(yaw: i32, pitch: i32, speed: i32, boost: i32) -> i32 {
    if atlas_runtime::active() {
        return 0;
    }
    if !(-MAX_TURN..=MAX_TURN).contains(&yaw)
        || !(-MAX_TURN..=MAX_TURN).contains(&pitch)
        || !(0..=MAX_TARGET).contains(&speed)
        || !(0..=1).contains(&boost)
    {
        return 0;
    }
    FLIGHT.with(|cell| {
        let mut f = cell.borrow_mut();
        let Some(f) = f.as_mut() else { return 0 };
        let Ok(p) = f.pose() else { return 0 };
        let command = input_command(p, yaw, pitch, speed, boost != 0);
        let Ok(next) = warp_core::predict_pose(p, command) else {
            return 0;
        };
        if !world_program::permit(p, next) || !atlas_runtime::permit(p, next) {
            return 0;
        }
        i32::from(f.apply(command).is_ok())
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_get(field: i32) -> i64 {
    FLIGHT.with(|cell| {
        let f = cell.borrow();
        let Some(f) = f.as_ref() else { return -1 };
        let Ok(p) = f.pose() else { return -1 };
        match field {
            0 => p.tick as i64,
            1..=3 => p.position[(field - 1) as usize],
            4..=6 => p.velocity[(field - 4) as usize],
            7 => i64::from(p.heading),
            8 => i64::from(p.pitch),
            9 => i64::from(p.boost),
            10 => f.digest() as i64,
            _ => -1,
        }
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn wf_scale() -> i32 {
    SCALE as i32
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_bad_commands_atomically() {
        assert_eq!(wf_init(), 1);
        let before = wf_get(10);
        assert_eq!(wf_step(4097, 0, 1, 0), 0);
        assert_eq!(wf_step(0, 0, -1, 0), 0);
        assert_eq!(wf_get(10), before);
    }
    #[test]
    fn native_and_abi_replay_agree() {
        let mut f = Flight::new().unwrap();
        assert_eq!(wf_init(), 1);
        for n in 0..3600 {
            let yaw = (n % 93) - 46;
            let pitch = (n % 51) - 25;
            let speed = 1000 + n % 300;
            let boost = n % 3 == 0;
            let c = input_command(f.pose().unwrap(), yaw, pitch, speed, boost);
            f.apply(c).unwrap();
            assert_eq!(wf_step(yaw, pitch, speed, i32::from(boost)), 1);
        }
        assert_eq!(f.digest() as i64, wf_get(10));
        assert_eq!(wf_get(0), 3601);
    }
}
