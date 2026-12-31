#!/usr/bin/env python3
# Warpfield loopback wrapper - Muse original code, Python stdlib only.
# Re-implements the exact semantics of crates/warp-wasm/src/survey_schedule.rs
# compile(horizon, quantum, mask) -> Schedule / Error{Shape,Budget,Accounting}
# for the loopback route. Rust evidence: cargo test on CI (see receipt).
import json, hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer

SHA = "d988247d4e9cf706fb2af41f5742aa91dc53f5d6"
MAX_BATCHES = 16; MAX_ALTERNATIVES = 8; MAX_TICKS = 1920

def h(x): return hashlib.sha256(json.dumps(x, sort_keys=True).encode()).hexdigest()

def compile_schedule(horizon, quantum, mask):
    # Returns (schedule_dict, error_name)
    if horizon == 0 or horizon > MAX_TICKS or quantum == 0 or quantum > 120 or horizon % quantum != 0:
        return None, "Shape"
    steps = horizon // quantum
    if steps == 0 or steps > MAX_BATCHES or mask == 0 or (mask >> steps) != 0:
        return None, "Shape"
    delays = [i for i in range(steps) if mask & (1 << i)]
    if len(delays) > MAX_ALTERNATIVES:
        return None, "Budget"
    # demand[i] = number of branches whose delay > i (CSR consumers check in Rust original)
    demand = [sum(1 for d in delays if d > i) for i in range(steps)]
    branches = []; prev = 0
    for d in delays:
        branches.append({"delay": d * quantum, "shared_steps": d - prev, "branch_steps": steps - d})
        prev = d
    dense_ticks = horizon * len(branches)
    actual_ticks = sum((b["shared_steps"] + b["branch_steps"]) * quantum for b in branches)
    reused_ticks = dense_ticks - actual_ticks
    dense_wait = sum(demand[i] * quantum for i in range(steps))
    shared_wait = sum((1 if demand[i] > 0 else 0) * quantum for i in range(steps))
    if dense_wait - shared_wait != reused_ticks or shared_wait != prev * quantum:
        return None, "Accounting"
    return {"horizon": horizon, "quantum": quantum, "branches": branches,
            "dense_ticks": dense_ticks, "actual_ticks": actual_ticks,
            "reused_ticks": reused_ticks, "shared_prefix_steps": prev}, None

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code); self.send_header("Content-Type", "application/json"); self.end_headers()
        self.wfile.write(body)
    def do_GET(self):
        if self.path == "/health":
            self._send(200, {"service": "warpfield-survey-schedule", "repo": "SalesSquad/warpfield",
                             "repo_main": SHA, "capability": "warpfield.warpfusion-shared-schedule",
                             "synthetic_only": True, "production_authority": False})
        else:
            self._send(404, {"error": "not_found"})
    def do_POST(self):
        if self.path != "/api/survey_schedule":
            self._send(404, {"error": "not_found"}); return
        n = int(self.headers.get("Content-Length", 0))
        try: data = json.loads(self.rfile.read(n) or b"{}")
        except Exception: self._send(400, {"error": "invalid_json"}); return
        if data.get("synthetic") is not True:
            self._send(400, {"error": "synthetic_only: synthetic=true required"}); return
        try:
            horizon = int(data["horizon"]); quantum = int(data["quantum"]); mask = int(data["mask"])
        except Exception:
            self._send(400, {"error": "horizon, quantum, mask (integers) required"}); return
        sched, err = compile_schedule(horizon, quantum, mask)
        if err:
            self._send(422, {"error": err, "source": "survey_schedule.rs Error", "input_sha256": h(data)}); return
        self._send(200, {"capability": "warpfield.warpfusion-shared-schedule", "synthetic": True,
                         "request": {"horizon": horizon, "quantum": quantum, "mask": mask},
                         "schedule": sched, "input_sha256": h(data)})

HTTPServer(("127.0.0.1", 18795), H).serve_forever()
