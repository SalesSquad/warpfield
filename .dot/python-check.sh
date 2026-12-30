#!/bin/bash
# Keep every original discovered suite; report all failures.
set -uo pipefail
rc=0
for d in neural neural/atlas/scripts neural/v3 research/living-atlas-overlay-20261202/scripts; do
    echo "== $d =="
    python3 -B -m unittest discover -s "$d" -p 'test_*.py' || rc=1
done
exit "$rc"
