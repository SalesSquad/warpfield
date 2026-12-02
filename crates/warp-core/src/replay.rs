use crate::codec::{decode_command, encode_command, read_u32, read_u64};
use crate::flight::{Flight, Session};
use crate::types::*;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Replay {
    pub(crate) initial: Vec<u8>,
    commands: Vec<FlightCommand>,
    expected_digest: u64,
}

impl Replay {
    pub fn record(initial: &Flight, commands: &[FlightCommand]) -> Result<Self, Error> {
        if commands.len() > MAX_REPLAY_COMMANDS {
            return Err(Error::ReplayCapacity);
        }
        let snapshot = initial.snapshot();
        if snapshot.len() > MAX_REPLAY_SNAPSHOT_BYTES {
            return Err(Error::ReplayCapacity);
        }
        let flight = Flight::restore(&snapshot)?;
        let mut session = Session::bounded(flight, commands.len(), 0)?;
        for &command in commands {
            session.execute(command)?;
        }
        Ok(Self {
            initial: snapshot,
            commands: commands.to_vec(),
            expected_digest: session.flight().digest(),
        })
    }

    pub fn encode(&self) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(
            REPLAY_HEADER_BYTES + self.initial.len() + COMMAND_BYTES * self.commands.len(),
        );
        bytes.extend_from_slice(b"WFR1");
        bytes.extend_from_slice(&(self.initial.len() as u32).to_le_bytes());
        bytes.extend_from_slice(&(self.commands.len() as u32).to_le_bytes());
        bytes.extend_from_slice(&self.expected_digest.to_le_bytes());
        bytes.extend_from_slice(&self.initial);
        for command in &self.commands {
            encode_command(&mut bytes, *command);
        }
        bytes
    }

    pub fn decode(bytes: &[u8]) -> Result<Self, Error> {
        if bytes.len() < REPLAY_HEADER_BYTES || &bytes[..4] != b"WFR1" {
            return Err(Error::ReplayFormat);
        }
        let initial_len = read_u32(&bytes[4..8])? as usize;
        let command_count = read_u32(&bytes[8..12])? as usize;
        let expected_digest = read_u64(&bytes[12..20])?;
        if initial_len > MAX_REPLAY_SNAPSHOT_BYTES || command_count > MAX_REPLAY_COMMANDS {
            return Err(Error::ReplayCapacity);
        }
        let command_bytes = command_count
            .checked_mul(COMMAND_BYTES)
            .ok_or(Error::ReplayCapacity)?;
        let expected_len = REPLAY_HEADER_BYTES
            .checked_add(initial_len)
            .and_then(|n| n.checked_add(command_bytes))
            .ok_or(Error::ReplayCapacity)?;
        if bytes.len() != expected_len {
            return Err(Error::ReplayFormat);
        }
        let initial = bytes[REPLAY_HEADER_BYTES..REPLAY_HEADER_BYTES + initial_len].to_vec();
        Flight::restore(&initial)?;
        let mut commands = Vec::with_capacity(command_count);
        for raw in bytes[REPLAY_HEADER_BYTES + initial_len..]
            .as_chunks::<COMMAND_BYTES>()
            .0
        {
            commands.push(decode_command(raw)?);
        }
        Ok(Self {
            initial,
            commands,
            expected_digest,
        })
    }

    pub fn verify(&self) -> Result<ReplayReport, Error> {
        let flight = Flight::restore(&self.initial)?;
        let start_tick = flight.tick();
        let mut session = Session::bounded(flight, self.commands.len(), 0)?;
        for &command in &self.commands {
            session.execute(command)?;
        }
        let actual = session.flight().digest();
        if actual != self.expected_digest {
            return Err(Error::ReplayMismatch {
                expected: self.expected_digest,
                actual,
            });
        }
        Ok(ReplayReport {
            command_count: self.commands.len(),
            start_tick,
            end_tick: session.flight().tick(),
            digest: actual,
            final_pose: session.flight().pose()?,
        })
    }

    pub fn expected_digest(&self) -> u64 {
        self.expected_digest
    }
}
