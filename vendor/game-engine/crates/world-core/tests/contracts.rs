use engine_world_core::*;
fn setup() -> World {
    let l = Limits {
        entities: 128,
        components: 2,
        component_bytes: 8,
        commands: 256,
    };
    World::new(l, Schema::new(&[(1, 4), (2, 8)], l).unwrap()).unwrap()
}
fn spawn(n: u32) -> Command {
    Command::Spawn(vec![(1, n.to_le_bytes().to_vec())])
}
fn restore(w: &World, b: &[u8]) -> Result<World, Error> {
    let l = Limits {
        entities: 128,
        components: 2,
        component_bytes: 8,
        commands: 256,
    };
    let _ = w;
    World::restore(b, l, Schema::new(&[(1, 4), (2, 8)], l).unwrap())
}
#[test]
fn lifecycle_and_archetypes() {
    let mut w = setup();
    let es = w.step(&[spawn(1), spawn(2), spawn(3)]).unwrap();
    w.step(&[Command::Despawn(es[1]), Command::Set(es[0], 2, vec![8; 8])])
        .unwrap();
    assert_eq!(w.entities().collect::<Vec<_>>(), vec![es[0], es[2]]);
    assert_eq!(w.query(&[2]).collect::<Vec<_>>(), vec![es[0]]);
    assert_eq!(w.archetype(es[0]).unwrap(), vec![1, 2]);
    let e = w.step(&[spawn(4)]).unwrap()[0];
    assert_eq!(e.index, es[1].index);
    assert_eq!(e.generation, 1);
    assert_eq!(w.get(es[1], 1), Err(Error::InvalidEntity));
    w.step(&[Command::Remove(es[0], 2)]).unwrap();
    assert_eq!(w.query(&[2]).count(), 0);
    assert_eq!(restore(&w, &w.snapshot()).unwrap(), w);
}
#[test]
fn errors_are_atomic() {
    let mut w = setup();
    let e = w.step(&[spawn(0)]).unwrap()[0];
    let before = w.clone();
    for commands in [
        vec![
            spawn(1),
            Command::Despawn(Entity {
                index: 127,
                generation: 0,
            }),
        ],
        vec![Command::Despawn(e), Command::Despawn(e)],
        vec![Command::Set(e, 1, vec![1])],
        vec![Command::Set(e, 99, vec![])],
        vec![Command::Spawn(vec![(1, vec![0; 4]), (1, vec![0; 4])])],
        vec![spawn(1); 257],
    ] {
        assert!(w.step(&commands).is_err());
        assert_eq!(w, before);
    }
    w.step(&vec![spawn(1); 127]).unwrap();
    let full = w.clone();
    assert_eq!(w.step(&[spawn(2)]), Err(Error::Capacity));
    assert_eq!(full, w);
}
#[test]
fn replay_rollback_full_state() {
    let mut a = setup();
    let mut history = History::new(70);
    history.record(&a);
    let mut inputs = Vec::new();
    let mut checkpoints = vec![a.snapshot()];
    for t in 0..60 {
        let mut cs = vec![spawn(t)];
        if t % 3 == 0
            && let Some(e) = a.entities().next()
        {
            cs.insert(0, Command::Despawn(e));
        }
        a.step(&cs).unwrap();
        inputs.push(cs);
        history.record(&a);
        checkpoints.push(a.snapshot());
    }
    let end = a.clone();
    history.rollback(&mut a, 20).unwrap();
    assert_eq!(a.snapshot(), checkpoints[20]);
    for cs in &inputs[20..] {
        a.step(cs).unwrap();
    }
    assert_eq!(a, end);
    assert_eq!(a.digest(), end.digest());
    let mut b = restore(&end, &checkpoints[0]).unwrap();
    for (i, cs) in inputs.iter().enumerate() {
        b.step(cs).unwrap();
        assert_eq!(b.snapshot(), checkpoints[i + 1]);
    }
    assert_eq!(b, end);
    assert_eq!(history.rollback(&mut a, 60), Err(Error::HistoryUnavailable));
}
#[test]
fn hostile_snapshots() {
    let mut w = setup();
    w.step(&[spawn(9), spawn(2)]).unwrap();
    let bytes = w.snapshot();
    for n in 0..bytes.len() {
        assert!(restore(&w, &bytes[..n]).is_err());
    }
    let mut trailing = bytes.clone();
    trailing.push(0);
    assert!(restore(&w, &trailing).is_err());
    // Every single-byte perturbation must either reject or re-encode identically.
    for i in 0..bytes.len() {
        for v in [0, 1, 127, 255] {
            let mut b = bytes.clone();
            b[i] = v;
            if let Ok(x) = restore(&w, &b) {
                assert_eq!(x.snapshot(), b);
            }
        }
    }
    assert!(restore(&w, b"SIM1").is_err());
}
#[test]
fn history_eviction_and_branch() {
    let mut w = setup();
    let mut h = History::new(2);
    h.record(&w);
    w.step(&[]).unwrap();
    h.record(&w);
    w.step(&[]).unwrap();
    h.record(&w);
    let before = w.clone();
    assert_eq!(h.rollback(&mut w, 0), Err(Error::HistoryUnavailable));
    assert_eq!(before, w);
    h.rollback(&mut w, 1).unwrap();
    w.step(&[spawn(5)]).unwrap();
    h.record(&w);
    h.rollback(&mut w, 2).unwrap();
    assert_eq!(w.len(), 1);
    let mut disabled = History::new(0);
    disabled.record(&w);
    assert_eq!(disabled.rollback(&mut w, 2), Err(Error::HistoryUnavailable));
}
#[test]
fn tick_overflow_and_generation_retirement() {
    let mut w = setup();
    w.step(&[spawn(1)]).unwrap();
    let mut b = w.snapshot();
    // Header 24 + schema 16, tick starts at 40; slot generation at 52.
    b[40..48].copy_from_slice(&u64::MAX.to_le_bytes());
    let mut max = restore(&w, &b).unwrap();
    let before = max.clone();
    assert_eq!(max.step(&[]), Err(Error::TickOverflow));
    assert_eq!(max, before);
    let mut b = w.snapshot();
    b[52..56].copy_from_slice(&(u32::MAX - 1).to_le_bytes());
    let mut old = restore(&w, &b).unwrap();
    let e = old.entities().next().unwrap();
    old.step(&[Command::Despawn(e)]).unwrap();
    let new = old.step(&[spawn(2)]).unwrap()[0];
    assert_ne!(new.index, e.index);
    assert_eq!(restore(&old, &old.snapshot()).unwrap(), old);
}

#[test]
fn canonical_empty_golden() {
    let l = Limits {
        entities: 1,
        components: 0,
        component_bytes: 0,
        commands: 1,
    };
    let w = World::new(l, Schema::new(&[], l).unwrap()).unwrap();
    let mut expected = b"WCS1".to_vec();
    for n in [1u32, 0, 0, 1, 0, 0, 0, 0, 0] {
        expected.extend(n.to_le_bytes());
    }
    assert_eq!(w.snapshot(), expected);
    assert_eq!(
        World::restore(&expected, l, Schema::new(&[], l).unwrap()).unwrap(),
        w
    );
}

#[test]
fn seeded_lifecycle_restore_continuation() {
    let mut w = setup();
    let mut seed = 42u64;
    let mut stale = Vec::new();
    for i in 0..2000 {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        let es = w.entities().collect::<Vec<_>>();
        let command = if es.is_empty() || (seed.is_multiple_of(3) && es.len() < 128) {
            spawn(i)
        } else {
            let e = es[(seed as usize) % es.len()];
            if seed % 3 == 1 {
                stale.push(e);
                Command::Despawn(e)
            } else {
                Command::Set(e, 2, seed.to_le_bytes().to_vec())
            }
        };
        let mut restored = restore(&w, &w.snapshot()).unwrap();
        assert_eq!(
            w.step(std::slice::from_ref(&command)),
            restored.step(&[command])
        );
        assert_eq!(w, restored);
        for &e in stale.iter().rev().take(8) {
            assert_eq!(w.get(e, 1), Err(Error::InvalidEntity));
        }
        let ids = w.entities().collect::<std::collections::BTreeSet<_>>();
        assert_eq!(ids.len(), w.len());
    }
}
