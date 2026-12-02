#![forbid(unsafe_code)]
//! Deterministic, bounded authoritative ECS. See the lane README for wire/API contracts.
use std::collections::{BTreeMap, BTreeSet, VecDeque};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Entity {
    pub index: u32,
    pub generation: u32,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    pub entities: u32,
    pub components: u32,
    pub component_bytes: u32,
    pub commands: u32,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    Capacity,
    InvalidEntity,
    UnknownComponent,
    DuplicateComponent,
    InvalidSchema,
    InvalidSnapshot,
    TickOverflow,
    HistoryUnavailable,
}
/// Fixed-width opaque canonical component bytes. The integration owner assigns IDs and codecs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Schema(BTreeMap<u32, u32>);
impl Schema {
    pub fn new(entries: &[(u32, u32)], limits: Limits) -> Result<Self, Error> {
        if entries.len() > limits.components as usize {
            return Err(Error::InvalidSchema);
        }
        let mut map = BTreeMap::new();
        for &(id, size) in entries {
            if size == 0 || size > limits.component_bytes || map.insert(id, size).is_some() {
                return Err(Error::InvalidSchema);
            }
        }
        Ok(Self(map))
    }
}
#[derive(Clone, Debug, PartialEq, Eq)]
struct Slot {
    generation: u32,
    dense: Option<usize>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
struct Row {
    entity: Entity,
    components: BTreeMap<u32, Vec<u8>>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct World {
    limits: Limits,
    schema: Schema,
    tick: u64,
    slots: Vec<Slot>,
    free: BTreeSet<u32>,
    rows: Vec<Row>,
}
#[derive(Clone, Debug)]
pub enum Command {
    Spawn(Vec<(u32, Vec<u8>)>),
    Despawn(Entity),
    Set(Entity, u32, Vec<u8>),
    Remove(Entity, u32),
}
impl World {
    pub fn new(limits: Limits, schema: Schema) -> Result<Self, Error> {
        Schema::new(
            &schema.0.iter().map(|(&a, &b)| (a, b)).collect::<Vec<_>>(),
            limits,
        )?;
        Ok(Self {
            limits,
            schema,
            tick: 0,
            slots: Vec::new(),
            free: BTreeSet::new(),
            rows: Vec::new(),
        })
    }
    pub fn tick(&self) -> u64 {
        self.tick
    }
    pub fn len(&self) -> usize {
        self.rows.len()
    }
    pub fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }
    pub fn entities(&self) -> impl Iterator<Item = Entity> + '_ {
        self.rows.iter().map(|r| r.entity)
    }
    fn row(&self, e: Entity) -> Result<usize, Error> {
        self.slots
            .get(e.index as usize)
            .filter(|s| s.generation == e.generation)
            .and_then(|s| s.dense)
            .ok_or(Error::InvalidEntity)
    }
    pub fn get(&self, e: Entity, id: u32) -> Result<Option<&[u8]>, Error> {
        Ok(self.rows[self.row(e)?]
            .components
            .get(&id)
            .map(Vec::as_slice))
    }
    /// Sorted component IDs are the archetype key; no mutable storage escapes.
    pub fn archetype(&self, e: Entity) -> Result<Vec<u32>, Error> {
        Ok(self.rows[self.row(e)?].components.keys().copied().collect())
    }
    pub fn query<'a>(&'a self, required: &'a [u32]) -> impl Iterator<Item = Entity> + 'a {
        self.rows
            .iter()
            .filter(move |r| required.iter().all(|id| r.components.contains_key(id)))
            .map(|r| r.entity)
    }
    fn validate(&self, id: u32, bytes: &[u8]) -> Result<(), Error> {
        if self
            .schema
            .0
            .get(&id)
            .copied()
            .ok_or(Error::UnknownComponent)? as usize
            != bytes.len()
        {
            return Err(Error::InvalidSchema);
        }
        Ok(())
    }
    fn apply(&mut self, command: &Command) -> Result<Option<Entity>, Error> {
        match command {
            Command::Spawn(components) => {
                if self.rows.len() >= self.limits.entities as usize {
                    return Err(Error::Capacity);
                }
                let mut map = BTreeMap::new();
                for (id, data) in components {
                    self.validate(*id, data)?;
                    if map.insert(*id, data.clone()).is_some() {
                        return Err(Error::DuplicateComponent);
                    }
                }
                // Exhausted generations are retired forever, preventing stale-handle resurrection.
                let index = if let Some(i) = self.free.pop_first() {
                    i as usize
                } else {
                    if self.slots.len() >= self.limits.entities as usize {
                        return Err(Error::Capacity);
                    }
                    self.slots.push(Slot {
                        generation: 0,
                        dense: None,
                    });
                    self.slots.len() - 1
                };
                let entity = Entity {
                    index: index as u32,
                    generation: self.slots[index].generation,
                };
                self.slots[index].dense = Some(self.rows.len());
                self.rows.push(Row {
                    entity,
                    components: map,
                });
                Ok(Some(entity))
            }
            Command::Despawn(e) => {
                let i = self.row(*e)?;
                self.rows.swap_remove(i);
                if i < self.rows.len() {
                    self.slots[self.rows[i].entity.index as usize].dense = Some(i);
                }
                let s = &mut self.slots[e.index as usize];
                s.dense = None;
                s.generation = s.generation.saturating_add(1);
                if s.generation < u32::MAX {
                    self.free.insert(e.index);
                }
                Ok(None)
            }
            Command::Set(e, id, data) => {
                let i = self.row(*e)?;
                self.validate(*id, data)?;
                self.rows[i].components.insert(*id, data.clone());
                Ok(None)
            }
            Command::Remove(e, id) => {
                let i = self.row(*e)?;
                if !self.schema.0.contains_key(id) {
                    return Err(Error::UnknownComponent);
                }
                self.rows[i].components.remove(id);
                Ok(None)
            }
        }
    }
    /// One explicit fixed tick. Sequential commands observe earlier commands; any error rolls back all state.
    /// Spawn results correspond to command order. No time source or external callbacks run here.
    pub fn step(&mut self, commands: &[Command]) -> Result<Vec<Entity>, Error> {
        if commands.len() > self.limits.commands as usize {
            return Err(Error::Capacity);
        }
        let tick = self.tick.checked_add(1).ok_or(Error::TickOverflow)?;
        let mut next = self.clone();
        let mut spawned = Vec::new();
        for c in commands {
            if let Some(e) = next.apply(c)? {
                spawned.push(e);
            }
        }
        next.tick = tick;
        *self = next;
        Ok(spawned)
    }
    /// WCS1, little endian, exact lengths, sorted schema/components, dense row order retained.
    pub fn snapshot(&self) -> Vec<u8> {
        let mut b = b"WCS1".to_vec();
        for n in [
            self.limits.entities,
            self.limits.components,
            self.limits.component_bytes,
            self.limits.commands,
            self.schema.0.len() as u32,
        ] {
            put32(&mut b, n);
        }
        for (&id, &size) in &self.schema.0 {
            put32(&mut b, id);
            put32(&mut b, size);
        }
        b.extend(self.tick.to_le_bytes());
        put32(&mut b, self.slots.len() as u32);
        for s in &self.slots {
            put32(&mut b, s.generation);
        }
        put32(&mut b, self.rows.len() as u32);
        for r in &self.rows {
            put32(&mut b, r.entity.index);
            put32(&mut b, r.components.len() as u32);
            for (&id, data) in &r.components {
                put32(&mut b, id);
                b.extend(data);
            }
        }
        b
    }
    /// Caller-supplied limits/schema are trust boundaries; embedded values must match exactly.
    pub fn restore(bytes: &[u8], limits: Limits, schema: Schema) -> Result<Self, Error> {
        let mut c = Cursor(bytes);
        if c.take(4)? != b"WCS1" {
            return Err(Error::InvalidSnapshot);
        }
        for n in [
            limits.entities,
            limits.components,
            limits.component_bytes,
            limits.commands,
            schema.0.len() as u32,
        ] {
            if c.u32()? != n {
                return Err(Error::InvalidSnapshot);
            }
        }
        for (&id, &size) in &schema.0 {
            if c.u32()? != id || c.u32()? != size {
                return Err(Error::InvalidSnapshot);
            }
        }
        let tick = u64::from_le_bytes(c.take(8)?.try_into().unwrap());
        let count = c.u32()?;
        if count > limits.entities {
            return Err(Error::InvalidSnapshot);
        }
        let mut w = Self::new(limits, schema)?;
        w.tick = tick;
        for _ in 0..count {
            w.slots.push(Slot {
                generation: c.u32()?,
                dense: None,
            });
        }
        let rows = c.u32()?;
        if rows > count {
            return Err(Error::InvalidSnapshot);
        }
        for _ in 0..rows {
            let index = c.u32()?;
            let slot = w
                .slots
                .get_mut(index as usize)
                .ok_or(Error::InvalidSnapshot)?;
            if slot.dense.is_some() || slot.generation == u32::MAX {
                return Err(Error::InvalidSnapshot);
            }
            let entity = Entity {
                index,
                generation: slot.generation,
            };
            slot.dense = Some(w.rows.len());
            let n = c.u32()?;
            if n > w.limits.components {
                return Err(Error::InvalidSnapshot);
            }
            let mut components = BTreeMap::new();
            let mut previous = None;
            for _ in 0..n {
                let id = c.u32()?;
                if previous.is_some_and(|p| p >= id) {
                    return Err(Error::InvalidSnapshot);
                }
                previous = Some(id);
                let size = *w.schema.0.get(&id).ok_or(Error::InvalidSnapshot)?;
                components.insert(id, c.take(size as usize)?.to_vec());
            }
            w.rows.push(Row { entity, components });
        }
        if !c.0.is_empty() {
            return Err(Error::InvalidSnapshot);
        }
        w.free = w
            .slots
            .iter()
            .enumerate()
            .filter(|(_, s)| s.dense.is_none() && s.generation < u32::MAX)
            .map(|(i, _)| i as u32)
            .collect();
        Ok(w)
    }
    /// Stable FNV-1a over the complete canonical snapshot. Not cryptographic authentication.
    pub fn digest(&self) -> u64 {
        self.snapshot().iter().fold(0xcbf29ce484222325, |h, b| {
            (h ^ u64::from(*b)).wrapping_mul(0x100000001b3)
        })
    }
}
fn put32(b: &mut Vec<u8>, n: u32) {
    b.extend(n.to_le_bytes());
}
struct Cursor<'a>(&'a [u8]);
impl<'a> Cursor<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8], Error> {
        if n > self.0.len() {
            return Err(Error::InvalidSnapshot);
        }
        let (a, b) = self.0.split_at(n);
        self.0 = b;
        Ok(a)
    }
    fn u32(&mut self) -> Result<u32, Error> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
}
/// Bounded full-state checkpoints. Recording a branch discards its abandoned future.
pub struct History {
    capacity: usize,
    states: VecDeque<World>,
}
impl History {
    pub fn new(capacity: usize) -> Self {
        Self {
            capacity,
            states: VecDeque::new(),
        }
    }
    pub fn record(&mut self, w: &World) {
        while self.states.back().is_some_and(|s| s.tick >= w.tick) {
            self.states.pop_back();
        }
        if self.capacity > 0 {
            self.states.push_back(w.clone());
            while self.states.len() > self.capacity {
                self.states.pop_front();
            }
        }
    }
    pub fn rollback(&mut self, w: &mut World, tick: u64) -> Result<(), Error> {
        let s = self
            .states
            .iter()
            .find(|s| s.tick == tick && s.schema == w.schema && s.limits == w.limits)
            .ok_or(Error::HistoryUnavailable)?
            .clone();
        *w = s;
        while self.states.back().is_some_and(|s| s.tick > tick) {
            self.states.pop_back();
        }
        Ok(())
    }
}
