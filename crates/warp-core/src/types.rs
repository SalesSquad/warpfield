use engine_world_core::{Error as WorldError, Limits};

pub const PROTOCOL: &str = "warpfield.authority.v2";
pub const SIMULATION_HZ: u32 = 60;
pub const GENESIS_TICK: u64 = 1;
pub const POSITION_LIMIT: i64 = 1_000_000_000_000;
pub const SPEED_LIMIT: i64 = 100_000;
pub const ACCELERATION_LIMIT: i32 = 1_000;
pub const ANGLE_UNITS_PER_TURN: i32 = 1_000_000;
pub const ANGLE_DELTA_LIMIT: i32 = 100_000;
pub const PITCH_LIMIT: i32 = ANGLE_UNITS_PER_TURN / 4;
pub const MAX_REPLAY_COMMANDS: usize = 10_000;
pub const MAX_REPLAY_SNAPSHOT_BYTES: usize = 4_096;
pub const MAX_RECEIPTS: usize = 10_000;
pub const MAX_CHECKPOINTS: usize = 4_096;

pub(crate) const POSITION_COMPONENT: u32 = 1;
pub(crate) const VELOCITY_COMPONENT: u32 = 2;
pub(crate) const ATTITUDE_COMPONENT: u32 = 3;
pub(crate) const FLAGS_COMPONENT: u32 = 4;
pub(crate) const BOOST_FLAG: u32 = 1;
pub(crate) const REPLAY_HEADER_BYTES: usize = 20;
pub(crate) const COMMAND_BYTES: usize = 48;

pub(crate) const WORLD_LIMITS: Limits = Limits {
    entities: 1,
    components: 4,
    component_bytes: 24,
    commands: 4,
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct InitialState {
    pub position: [i64; 3],
    pub velocity: [i64; 3],
    pub heading: i32,
    pub pitch: i32,
    pub boost: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Pose {
    pub tick: u64,
    pub position: [i64; 3],
    pub velocity: [i64; 3],
    pub heading: i32,
    pub pitch: i32,
    pub boost: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FlightCommand {
    pub command_id: u128,
    pub expected_tick: u64,
    /// World-space acceleration in fixed units per tick squared.
    pub acceleration: [i32; 3],
    /// Fixed-turn units; one full turn is `ANGLE_UNITS_PER_TURN`.
    pub yaw_delta: i32,
    pub pitch_delta: i32,
    pub boost: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TransitionReceipt {
    pub command: FlightCommand,
    pub before: Pose,
    pub after: Pose,
    pub before_digest: u64,
    pub after_digest: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ReplayReport {
    pub command_count: usize,
    pub start_tick: u64,
    pub end_tick: u64,
    pub digest: u64,
    pub final_pose: Pose,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    Authority(WorldError),
    InvalidInitialState,
    InvalidSnapshot,
    InvalidCommand,
    StaleTick { expected: u64, actual: u64 },
    CommandConflict { command_id: u128 },
    ReplayFormat,
    ReplayCapacity,
    ReplayMismatch { expected: u64, actual: u64 },
}

impl From<WorldError> for Error {
    fn from(value: WorldError) -> Self {
        Self::Authority(value)
    }
}
