use crate::types::*;
use engine_world_core::{Entity, Schema, World};

pub(crate) fn schema() -> Result<Schema, Error> {
    Ok(Schema::new(
        &[
            (POSITION_COMPONENT, 24),
            (VELOCITY_COMPONENT, 24),
            (ATTITUDE_COMPONENT, 8),
            (FLAGS_COMPONENT, 4),
        ],
        WORLD_LIMITS,
    )?)
}

pub(crate) fn component(world: &World, ship: Entity, id: u32) -> Result<&[u8], Error> {
    world.get(ship, id)?.ok_or(Error::InvalidSnapshot)
}

pub(crate) fn validate_initial(initial: InitialState) -> Result<(), Error> {
    if !valid_position(initial.position)
        || !valid_velocity(initial.velocity)
        || !(-PITCH_LIMIT..=PITCH_LIMIT).contains(&initial.pitch)
    {
        return Err(Error::InvalidInitialState);
    }
    Ok(())
}

pub(crate) fn validate_command(command: FlightCommand) -> Result<(), Error> {
    if command
        .acceleration
        .iter()
        .any(|value| !(-ACCELERATION_LIMIT..=ACCELERATION_LIMIT).contains(value))
        || !(-ANGLE_DELTA_LIMIT..=ANGLE_DELTA_LIMIT).contains(&command.yaw_delta)
        || !(-ANGLE_DELTA_LIMIT..=ANGLE_DELTA_LIMIT).contains(&command.pitch_delta)
    {
        return Err(Error::InvalidCommand);
    }
    Ok(())
}

pub(crate) fn integrate(before: Pose, command: FlightCommand) -> Result<Pose, Error> {
    let mut velocity = before.velocity;
    let mut position = before.position;
    for axis in 0..3 {
        velocity[axis] = velocity[axis]
            .checked_add(i64::from(command.acceleration[axis]))
            .ok_or(Error::InvalidCommand)?
            .clamp(-SPEED_LIMIT, SPEED_LIMIT);
        let candidate = position[axis]
            .checked_add(velocity[axis])
            .ok_or(Error::InvalidCommand)?;
        position[axis] = candidate.clamp(-POSITION_LIMIT, POSITION_LIMIT);
        if candidate != position[axis] {
            velocity[axis] = 0;
        }
    }
    Ok(Pose {
        tick: before.tick.checked_add(1).ok_or(Error::InvalidCommand)?,
        position,
        velocity,
        heading: wrap_heading(
            before
                .heading
                .checked_add(command.yaw_delta)
                .ok_or(Error::InvalidCommand)?,
        ),
        pitch: before
            .pitch
            .checked_add(command.pitch_delta)
            .ok_or(Error::InvalidCommand)?
            .clamp(-PITCH_LIMIT, PITCH_LIMIT),
        boost: command.boost,
    })
}

pub(crate) fn valid_position(values: [i64; 3]) -> bool {
    values
        .iter()
        .all(|value| (-POSITION_LIMIT..=POSITION_LIMIT).contains(value))
}

pub(crate) fn valid_velocity(values: [i64; 3]) -> bool {
    values
        .iter()
        .all(|value| (-SPEED_LIMIT..=SPEED_LIMIT).contains(value))
}

pub(crate) fn wrap_heading(value: i32) -> i32 {
    value.rem_euclid(ANGLE_UNITS_PER_TURN)
}

pub(crate) fn flags(boost: bool) -> u32 {
    if boost { BOOST_FLAG } else { 0 }
}

pub(crate) fn encode_i64x3(values: [i64; 3]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(24);
    for value in values {
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    bytes
}

pub(crate) fn decode_i64x3(bytes: &[u8]) -> Option<[i64; 3]> {
    if bytes.len() != 24 {
        return None;
    }
    Some([
        i64::from_le_bytes(bytes[0..8].try_into().ok()?),
        i64::from_le_bytes(bytes[8..16].try_into().ok()?),
        i64::from_le_bytes(bytes[16..24].try_into().ok()?),
    ])
}

pub(crate) fn encode_i32x2(first: i32, second: i32) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(8);
    bytes.extend_from_slice(&first.to_le_bytes());
    bytes.extend_from_slice(&second.to_le_bytes());
    bytes
}

pub(crate) fn decode_i32x2(bytes: &[u8]) -> Option<(i32, i32)> {
    if bytes.len() != 8 {
        return None;
    }
    Some((
        i32::from_le_bytes(bytes[0..4].try_into().ok()?),
        i32::from_le_bytes(bytes[4..8].try_into().ok()?),
    ))
}

pub(crate) fn decode_u32(bytes: &[u8]) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.try_into().ok()?))
}

pub(crate) fn encode_command(bytes: &mut Vec<u8>, command: FlightCommand) {
    bytes.extend_from_slice(&command.command_id.to_le_bytes());
    bytes.extend_from_slice(&command.expected_tick.to_le_bytes());
    for value in command.acceleration {
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    bytes.extend_from_slice(&command.yaw_delta.to_le_bytes());
    bytes.extend_from_slice(&command.pitch_delta.to_le_bytes());
    bytes.push(u8::from(command.boost));
    bytes.extend_from_slice(&[0; 3]);
}

pub(crate) fn decode_command(bytes: &[u8]) -> Result<FlightCommand, Error> {
    if bytes.len() != COMMAND_BYTES || bytes[45..48] != [0; 3] || bytes[44] > 1 {
        return Err(Error::ReplayFormat);
    }
    let command = FlightCommand {
        command_id: u128::from_le_bytes(bytes[0..16].try_into().map_err(|_| Error::ReplayFormat)?),
        expected_tick: read_u64(&bytes[16..24])?,
        acceleration: [
            read_i32(&bytes[24..28])?,
            read_i32(&bytes[28..32])?,
            read_i32(&bytes[32..36])?,
        ],
        yaw_delta: read_i32(&bytes[36..40])?,
        pitch_delta: read_i32(&bytes[40..44])?,
        boost: bytes[44] == 1,
    };
    validate_command(command)?;
    Ok(command)
}

pub(crate) fn read_u32(bytes: &[u8]) -> Result<u32, Error> {
    Ok(u32::from_le_bytes(
        bytes.try_into().map_err(|_| Error::ReplayFormat)?,
    ))
}

pub(crate) fn read_u64(bytes: &[u8]) -> Result<u64, Error> {
    Ok(u64::from_le_bytes(
        bytes.try_into().map_err(|_| Error::ReplayFormat)?,
    ))
}

pub(crate) fn read_i32(bytes: &[u8]) -> Result<i32, Error> {
    Ok(i32::from_le_bytes(
        bytes.try_into().map_err(|_| Error::ReplayFormat)?,
    ))
}
