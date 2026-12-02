use crate::types::REPLAY_HEADER_BYTES;
use crate::*;

fn command(id: u128, tick: u64, seed: i32) -> FlightCommand {
    FlightCommand {
        command_id: id,
        expected_tick: tick,
        acceleration: [seed % 19 - 9, 3 - seed % 7, seed % 11 - 5],
        yaw_delta: seed % 2_001 - 1_000,
        pitch_delta: seed % 401 - 200,
        boost: seed % 5 == 0,
    }
}

fn commands(count: usize, start_tick: u64) -> Vec<FlightCommand> {
    (0..count)
        .map(|index| {
            command(
                u128::from(start_tick) + index as u128 + 1,
                start_tick + index as u64,
                index as i32,
            )
        })
        .collect()
}

#[test]
fn deterministic_replay_over_ten_thousand_ticks() {
    let initial = Flight::new().unwrap();
    let commands = commands(10_000, initial.tick());
    let replay = Replay::record(&initial, &commands).unwrap();
    let first = replay.verify().unwrap();
    let second = Replay::decode(&replay.encode()).unwrap().verify().unwrap();
    assert_eq!(first, second);
    assert_eq!(first.command_count, 10_000);
    assert_eq!(first.end_tick, GENESIS_TICK + 10_000);
}

#[test]
fn snapshot_restore_resumes_exactly() {
    let mut live = Session::new(Flight::new().unwrap()).unwrap();
    for command in commands(200, live.flight().tick()) {
        live.execute(command).unwrap();
    }
    let snapshot = live.flight().snapshot();
    let mut restored = Session::new(Flight::restore(&snapshot).unwrap()).unwrap();
    let suffix = commands(300, live.flight().tick());
    for command in suffix {
        live.execute(command).unwrap();
        restored.execute(command).unwrap();
    }
    assert_eq!(live.flight().snapshot(), restored.flight().snapshot());
    assert_eq!(live.flight().digest(), restored.flight().digest());
}

#[test]
fn invalid_and_stale_commands_are_atomic() {
    let mut flight = Flight::new().unwrap();
    let before = flight.snapshot();
    let mut invalid = command(1, flight.tick(), 0);
    invalid.acceleration[0] = ACCELERATION_LIMIT + 1;
    assert_eq!(flight.apply(invalid), Err(Error::InvalidCommand));
    assert_eq!(flight.snapshot(), before);
    let stale = command(2, flight.tick() + 1, 0);
    assert!(matches!(flight.apply(stale), Err(Error::StaleTick { .. })));
    assert_eq!(flight.snapshot(), before);
}

#[test]
fn command_ids_are_idempotent_and_conflicts_fail_closed() {
    let mut session = Session::new(Flight::new().unwrap()).unwrap();
    let first_command = command(77, session.flight().tick(), 4);
    let first = session.execute(first_command).unwrap();
    let duplicate = session.execute(first_command).unwrap();
    assert_eq!(first, duplicate);
    assert_eq!(session.flight().tick(), first.after.tick);
    let mut conflict = first_command;
    conflict.acceleration[0] += 1;
    assert_eq!(
        session.execute(conflict),
        Err(Error::CommandConflict { command_id: 77 })
    );
    assert_eq!(session.flight().digest(), first.after_digest);
}

#[test]
fn rollback_discards_abandoned_future_and_accepts_a_new_branch() {
    let mut session = Session::bounded(Flight::new().unwrap(), 32, 32).unwrap();
    for command in commands(10, session.flight().tick()) {
        session.execute(command).unwrap();
    }
    let branch_tick = GENESIS_TICK + 4;
    let branch_pose = session.rollback(branch_tick).unwrap();
    assert_eq!(branch_pose.tick, branch_tick);
    assert!(
        session
            .receipts()
            .all(|receipt| receipt.after.tick <= branch_tick)
    );
    let branch = FlightCommand {
        command_id: 1_000,
        expected_tick: branch_tick,
        acceleration: [-500, 400, 300],
        yaw_delta: 9_000,
        pitch_delta: -7_000,
        boost: true,
    };
    let receipt = session.execute(branch).unwrap();
    assert_eq!(receipt.before.tick, branch_tick);
    assert_eq!(receipt.after.tick, branch_tick + 1);
}

#[test]
fn replay_rejects_truncation_corruption_and_noncanonical_padding() {
    let initial = Flight::new().unwrap();
    let replay = Replay::record(&initial, &commands(32, initial.tick())).unwrap();
    let bytes = replay.encode();
    for length in [0, 1, 19, 20, bytes.len() - 1] {
        assert!(Replay::decode(&bytes[..length]).is_err());
    }
    let mut wrong_digest = bytes.clone();
    wrong_digest[12] ^= 1;
    let decoded = Replay::decode(&wrong_digest).unwrap();
    assert!(matches!(
        decoded.verify(),
        Err(Error::ReplayMismatch { .. })
    ));
    let mut bad_padding = bytes;
    let command_start = REPLAY_HEADER_BYTES + replay.initial.len();
    bad_padding[command_start + 47] = 1;
    assert_eq!(Replay::decode(&bad_padding), Err(Error::ReplayFormat));
}

#[test]
fn boundaries_stop_velocity_and_angles_are_canonical() {
    let initial = InitialState {
        position: [POSITION_LIMIT, 0, 0],
        velocity: [1, 0, 0],
        heading: ANGLE_UNITS_PER_TURN - 10,
        pitch: PITCH_LIMIT - 10,
        boost: false,
    };
    let mut flight = Flight::with_state(initial).unwrap();
    let receipt = flight
        .apply(FlightCommand {
            command_id: 1,
            expected_tick: flight.tick(),
            acceleration: [0; 3],
            yaw_delta: 20,
            pitch_delta: 20,
            boost: true,
        })
        .unwrap();
    assert_eq!(receipt.after.position[0], POSITION_LIMIT);
    assert_eq!(receipt.after.velocity[0], 0);
    assert_eq!(receipt.after.heading, 10);
    assert_eq!(receipt.after.pitch, PITCH_LIMIT);
    assert!(receipt.after.boost);
}

#[test]
fn restored_snapshots_reject_unknown_flags() {
    let flight = Flight::new().unwrap();
    let mut snapshot = flight.snapshot();
    let last = snapshot.len() - 4;
    snapshot[last..].copy_from_slice(&2u32.to_le_bytes());
    assert_eq!(Flight::restore(&snapshot), Err(Error::InvalidSnapshot));
}
