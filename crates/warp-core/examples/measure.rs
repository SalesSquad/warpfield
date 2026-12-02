use std::time::Instant;
use warp_core::{Flight, FlightCommand, Session};

fn main() {
    let mut session = Session::bounded(Flight::new().expect("flight"), 0, 0).expect("session");
    let count = 100_000u64;
    let start = Instant::now();
    for index in 0..count {
        let tick = session.flight().tick();
        session
            .execute(FlightCommand {
                command_id: u128::from(index) + 1,
                expected_tick: tick,
                acceleration: [
                    (index % 19) as i32 - 9,
                    (index % 7) as i32 - 3,
                    (index % 11) as i32 - 5,
                ],
                yaw_delta: (index % 2_001) as i32 - 1_000,
                pitch_delta: (index % 401) as i32 - 200,
                boost: index % 5 == 0,
            })
            .expect("accepted command");
    }
    let elapsed = start.elapsed();
    println!(
        "commands={count} ticks={} digest={} elapsed_ms={:.3} ns_per_command={:.1}",
        session.flight().tick(),
        session.flight().digest(),
        elapsed.as_secs_f64() * 1_000.0,
        elapsed.as_nanos() as f64 / count as f64,
    );
}
