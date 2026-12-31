//! Local synthetic-only survey-schedule adapter; no network or authority.
#[path = "dependency.rs"]
mod survey_dependency;
#[path = "survey_schedule.rs"]
mod survey_schedule;
use std::io::{self, BufRead, Read, Write};

fn response(line: &str) -> String {
    let mut fields = line.split_ascii_whitespace();
    // Require explicit synthetic scope per request; no JSON coercion.
    if fields.next() != Some("synthetic-v1") {
        return "{\"error\":\"synthetic_only\"}".to_owned();
    }
    let parsed = (|| {
        let parse = |s: &str| {
            if s.is_empty() || !s.bytes().all(|b| b.is_ascii_digit()) { return None; }
            s.parse::<u32>().ok()
        };
        let h = parse(fields.next()?)?;
        let q = parse(fields.next()?)?;
        let m = parse(fields.next()?)?;
        if fields.next().is_some() { return None; }
        Some((h, q, m))
    })();
    let Some((h, q, m)) = parsed else {
        return "{\"error\":\"invalid_request\"}".to_owned();
    };
    match survey_schedule::compile(h, q, m) {
        Ok(p) => {
            let branches = p.branches.iter().map(|b| format!(
                "{{\"delay\":{},\"shared_steps\":{},\"branch_steps\":{}}}",
                b.delay, b.shared_steps, b.branch_steps
            )).collect::<Vec<_>>().join(",");
            format!(
                "{{\"horizon\":{},\"quantum\":{},\"branches\":[{}],\"dense_ticks\":{},\"actual_ticks\":{},\"reused_ticks\":{},\"shared_prefix_steps\":{}}}",
                p.horizon, p.quantum, branches, p.dense_ticks, p.actual_ticks,
                p.reused_ticks, p.shared_prefix_steps
            )
        }
        Err(e) => format!("{{\"error\":\"{e:?}\"}}"),
    }
}

fn main() -> io::Result<()> {
    // This is a local QA adapter only. Bound each line before allocation.
    let mut reader = io::stdin().lock();
    let mut writer = io::stdout().lock();
    loop {
        let mut line = Vec::new();
        let n = reader.by_ref().take(129).read_until(b'\n', &mut line)?;
        if n == 0 { break; }
        if n > 128 || line.last() != Some(&b'\n') {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "request line exceeds 128 bytes or lacks newline"));
        }
        let result = match std::str::from_utf8(&line) {
            Ok(line) => response(line),
            Err(_) => "{\"error\":\"invalid_request\"}".to_owned(),
        };
        writeln!(writer, "{result}")?;
        writer.flush()?;
    }
    Ok(())
}
