#!/usr/bin/env python3
"""Qualification only. The runtime adapter and authoritative schedule are Rust."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
def main():
    if len(sys.argv) != 2:
        raise SystemExit("usage: python3 -B native/parity.py NATIVE_BINARY")
    child = Path(sys.argv[1]).resolve(strict=True)
    raw = (ROOT / "warp_service.py").read_bytes()
    assert hashlib.sha1(f"blob {len(raw)}\0".encode() + raw).hexdigest() == "864f04ba03a15a7038585f2c6ea1c0690c5cb2a9"
    # The incumbent starts HTTP at import. Execute only the unchanged pure prefix.
    incumbent = {}
    exec(compile(raw.split(b"class H(", 1)[0], "warp_service.py", "exec"), incumbent)
    reference = incumbent["compile_schedule"]
    proc = subprocess.Popen([str(child)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            text=True, encoding="utf-8", bufsize=1)
    digest = hashlib.sha256()
    valid = invalid = total = 0
    def ask(line, expected):
        nonlocal valid, invalid, total
        proc.stdin.write(line + "\n")
        proc.stdin.flush()
        result = json.loads(proc.stdout.readline())
        assert result == expected, (line, result, expected)
        digest.update((line + "\n" + json.dumps(result, sort_keys=True) + "\n").encode())
        total += 1
        if "error" in result: invalid += 1
        else: valid += 1
    try:
        # All 1..16-step masks. Each admitted mask repeated with the same input,
        # followed by an invalid request. Include over-budget masks separately.
        for steps in range(1, 17):
            for m in range(1, 1 << steps):
                q = (1, 7, 120)[(steps + m) % 3]
                h = steps * q
                plan, error = reference(h, q, m)
                line = f"synthetic-v1 {h} {q} {m}"
                if error is not None:
                    ask(line, {"error": error})
                    continue
                ask(line, plan)
                ask(line, plan)
                ask(f"synthetic-v1 {h} 0 {m}", {"error": "Shape"})
        for h, q, m in [(0, 120, 7), (481, 120, 1), (1921, 120, 1),
                        (480, 120, 0), (480, 120, 16), (1920, 120, 511),
                        (16, 1, 65536), (1, 121, 1)]:
            plan, error = reference(h, q, m)
            ask(f"synthetic-v1 {h} {q} {m}", plan if error is None else {"error": error})
        for row, error in [("16 4 6", "synthetic_only"),
                           ("synthetic-v1 -1 4 6", "invalid_request"),
                           ("synthetic-v1 +16 4 6", "invalid_request"),
                           ("synthetic-v1 16 4 4294967296", "invalid_request"),
                           ("synthetic-v1 16 4 6 extra", "invalid_request"),
                           ("synthetic-v1 16 4", "invalid_request")]:
            ask(row, {"error": error})
        proc.stdin.close()
        assert proc.wait(timeout=10) == 0
        # A fresh process cannot retain a plan from the first process.
        for row in ["synthetic-v1 0 4 6\n", "synthetic-v1 16 4 6\n"]:
            result = subprocess.run([str(child)], input=row, text=True, capture_output=True, check=True)
            h, q, m = map(int, row.split()[1:])
            plan, error = reference(h, q, m)
            assert json.loads(result.stdout) == (plan if error is None else {"error": error})
        for row in ["x"*129+"\n", "synthetic-v1 16 4 6"]:
            result = subprocess.run([str(child)], input=row, text=True, capture_output=True)
            assert result.returncode != 0 and not result.stdout
        print(f"PASS records={total} valid={valid} invalid={invalid} transcript_sha256={digest.hexdigest()} restart=2 bounds=2")
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()

if __name__ == "__main__":
    main()
