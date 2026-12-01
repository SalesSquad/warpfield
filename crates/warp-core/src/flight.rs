use crate::codec::{
    component, decode_i32x2, decode_i64x3, decode_u32, encode_i32x2, encode_i64x3, flags,
    integrate, schema, valid_position, valid_velocity, validate_command, validate_initial,
    wrap_heading,
};
use crate::types::*;
use engine_world_core::{Command as WorldCommand, Entity, History, World};
use std::collections::VecDeque;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Flight {
    world: World,
    ship: Entity,
}

/// Shared exact numerical transition for speculative single-ship rollouts.
/// Does not mutate an ECS world, create a receipt, or grant execution.
pub fn predict_pose(before: Pose, command: FlightCommand) -> Result<Pose, Error> {
    if before.tick < GENESIS_TICK
        || !valid_position(before.position)
        || !valid_velocity(before.velocity)
        || !(0..ANGLE_UNITS_PER_TURN).contains(&before.heading)
        || !(-PITCH_LIMIT..=PITCH_LIMIT).contains(&before.pitch)
    {
        return Err(Error::InvalidSnapshot);
    }
    if command.expected_tick != before.tick {
        return Err(Error::StaleTick {
            expected: command.expected_tick,
            actual: before.tick,
        });
    }
    validate_command(command)?;
    integrate(before, command)
}

impl Flight {
    pub fn new() -> Result<Self, Error> {
        Self::with_state(InitialState::default())
    }

    pub fn with_state(initial: InitialState) -> Result<Self, Error> {
        validate_initial(initial)?;
        let schema = schema()?;
        let mut world = World::new(WORLD_LIMITS, schema)?;
        let spawned = world.step(&[WorldCommand::Spawn(vec![
            (POSITION_COMPONENT, encode_i64x3(initial.position)),
            (VELOCITY_COMPONENT, encode_i64x3(initial.velocity)),
            (
                ATTITUDE_COMPONENT,
                encode_i32x2(wrap_heading(initial.heading), initial.pitch),
            ),
            (FLAGS_COMPONENT, flags(initial.boost).to_le_bytes().to_vec()),
        ])])?;
        let ship = *spawned.first().ok_or(Error::InvalidInitialState)?;
        let flight = Self { world, ship };
        flight.validate_contract()?;
        Ok(flight)
    }

    pub fn restore(snapshot: &[u8]) -> Result<Self, Error> {
        if snapshot.len() > MAX_REPLAY_SNAPSHOT_BYTES {
            return Err(Error::InvalidSnapshot);
        }
        let world = World::restore(snapshot, WORLD_LIMITS, schema()?)
            .map_err(|_| Error::InvalidSnapshot)?;
        let ship = {
            let mut entities = world.entities();
            let ship = entities.next().ok_or(Error::InvalidSnapshot)?;
            if entities.next().is_some() {
                return Err(Error::InvalidSnapshot);
            }
            ship
        };
        let flight = Self { world, ship };
        flight.validate_contract()?;
        Ok(flight)
    }

    pub fn tick(&self) -> u64 {
        self.world.tick()
    }

    pub fn pose(&self) -> Result<Pose, Error> {
        let position = decode_i64x3(component(&self.world, self.ship, POSITION_COMPONENT)?)
            .ok_or(Error::InvalidSnapshot)?;
        let velocity = decode_i64x3(component(&self.world, self.ship, VELOCITY_COMPONENT)?)
            .ok_or(Error::InvalidSnapshot)?;
        let (heading, pitch) = decode_i32x2(component(&self.world, self.ship, ATTITUDE_COMPONENT)?)
            .ok_or(Error::InvalidSnapshot)?;
        let raw_flags = decode_u32(component(&self.world, self.ship, FLAGS_COMPONENT)?)
            .ok_or(Error::InvalidSnapshot)?;
        Ok(Pose {
            tick: self.world.tick(),
            position,
            velocity,
            heading,
            pitch,
            boost: raw_flags & BOOST_FLAG != 0,
        })
    }

    pub fn snapshot(&self) -> Vec<u8> {
        self.world.snapshot()
    }

    pub fn digest(&self) -> u64 {
        self.world.digest()
    }

    pub fn apply(&mut self, command: FlightCommand) -> Result<TransitionReceipt, Error> {
        let before = self.pose()?;
        let next = predict_pose(before, command)?;
        let before_digest = self.digest();
        let updates = [
            WorldCommand::Set(self.ship, POSITION_COMPONENT, encode_i64x3(next.position)),
            WorldCommand::Set(self.ship, VELOCITY_COMPONENT, encode_i64x3(next.velocity)),
            WorldCommand::Set(
                self.ship,
                ATTITUDE_COMPONENT,
                encode_i32x2(next.heading, next.pitch),
            ),
            WorldCommand::Set(
                self.ship,
                FLAGS_COMPONENT,
                flags(next.boost).to_le_bytes().to_vec(),
            ),
        ];
        self.world.step(&updates)?;
        let after = self.pose()?;
        let receipt = TransitionReceipt {
            command,
            before,
            after,
            before_digest,
            after_digest: self.digest(),
        };
        debug_assert_eq!(receipt.after.tick, receipt.before.tick + 1);
        Ok(receipt)
    }

    fn validate_contract(&self) -> Result<(), Error> {
        if self.world.len() != 1 || self.world.tick() < GENESIS_TICK {
            return Err(Error::InvalidSnapshot);
        }
        if self.world.archetype(self.ship)?
            != vec![
                POSITION_COMPONENT,
                VELOCITY_COMPONENT,
                ATTITUDE_COMPONENT,
                FLAGS_COMPONENT,
            ]
        {
            return Err(Error::InvalidSnapshot);
        }
        let pose = self.pose()?;
        if !valid_position(pose.position)
            || !valid_velocity(pose.velocity)
            || !(0..ANGLE_UNITS_PER_TURN).contains(&pose.heading)
            || !(-PITCH_LIMIT..=PITCH_LIMIT).contains(&pose.pitch)
        {
            return Err(Error::InvalidSnapshot);
        }
        let raw_flags = decode_u32(component(&self.world, self.ship, FLAGS_COMPONENT)?)
            .ok_or(Error::InvalidSnapshot)?;
        if raw_flags & !BOOST_FLAG != 0 {
            return Err(Error::InvalidSnapshot);
        }
        Ok(())
    }
}

pub struct Session {
    flight: Flight,
    receipts: VecDeque<TransitionReceipt>,
    receipt_capacity: usize,
    history: History,
}

impl Session {
    pub fn new(flight: Flight) -> Result<Self, Error> {
        Self::bounded(flight, 512, 512)
    }

    pub fn bounded(
        flight: Flight,
        receipt_capacity: usize,
        checkpoint_capacity: usize,
    ) -> Result<Self, Error> {
        if receipt_capacity > MAX_RECEIPTS || checkpoint_capacity > MAX_CHECKPOINTS {
            return Err(Error::ReplayCapacity);
        }
        flight.validate_contract()?;
        let mut history = History::new(checkpoint_capacity);
        history.record(&flight.world);
        Ok(Self {
            flight,
            receipts: VecDeque::with_capacity(receipt_capacity),
            receipt_capacity,
            history,
        })
    }

    pub fn flight(&self) -> &Flight {
        &self.flight
    }

    pub fn execute(&mut self, command: FlightCommand) -> Result<TransitionReceipt, Error> {
        if let Some(existing) = self
            .receipts
            .iter()
            .find(|receipt| receipt.command.command_id == command.command_id)
        {
            return if existing.command == command {
                Ok(existing.clone())
            } else {
                Err(Error::CommandConflict {
                    command_id: command.command_id,
                })
            };
        }
        let receipt = self.flight.apply(command)?;
        self.history.record(&self.flight.world);
        if self.receipt_capacity > 0 {
            if self.receipts.len() == self.receipt_capacity {
                self.receipts.pop_front();
            }
            self.receipts.push_back(receipt.clone());
        }
        Ok(receipt)
    }

    pub fn rollback(&mut self, tick: u64) -> Result<Pose, Error> {
        self.history.rollback(&mut self.flight.world, tick)?;
        self.flight.validate_contract()?;
        self.receipts.retain(|receipt| receipt.after.tick <= tick);
        self.flight.pose()
    }

    pub fn receipts(&self) -> impl Iterator<Item = &TransitionReceipt> {
        self.receipts.iter()
    }
}
