#![forbid(unsafe_code)]
//! Warpfield's deterministic single-ship authority.
//!
//! The crate adapts the source-pinned `engine-world-core` authority rather than
//! defining a second world model. It owns Warpfield's component schema, bounded
//! command contract, idempotent receipts, checkpoints, rollback and replay.

mod codec;
mod flight;
mod replay;
mod types;

pub use flight::{Flight, Session, predict_pose};
pub use replay::Replay;
pub use types::{
    ACCELERATION_LIMIT, ANGLE_DELTA_LIMIT, ANGLE_UNITS_PER_TURN, Error, FlightCommand,
    GENESIS_TICK, InitialState, MAX_CHECKPOINTS, MAX_RECEIPTS, MAX_REPLAY_COMMANDS,
    MAX_REPLAY_SNAPSHOT_BYTES, PITCH_LIMIT, POSITION_LIMIT, PROTOCOL, Pose, ReplayReport,
    SIMULATION_HZ, SPEED_LIMIT, TransitionReceipt,
};

#[cfg(test)]
mod tests;
