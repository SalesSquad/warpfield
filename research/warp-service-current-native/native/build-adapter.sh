#!/bin/bash
# Build the original Rust module, never a translated schedule implementation.
set -euo pipefail
if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then echo "usage: bash native/build-adapter.sh WARP_SOURCE_ROOT NEW_OUTPUT_PATH [--materialized]" >&2; exit 2; fi
repo=$1
output=$2
mode=${3:-git}
case "$mode" in git|--materialized) ;; *) exit 2;; esac
case "$output" in /*) ;; *) output="$PWD/$output";; esac
if [ -e "$output" ] || [ -L "$output" ]; then echo "output already exists" >&2; exit 2; fi
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
source_rev=206c6e1dd9c983578e5744782fc1e5c749def9ff
if [ "$mode" = git ]; then git -C "$repo" cat-file -e "$source_rev^{commit}"; fi
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir "$tmp/sampo"
materialize() {
  local path=$1 expected=$2 dest=$3
  if [ "$mode" = git ]; then
    test "$(git -C "$repo" rev-parse "$source_rev:$path")" = "$expected"
    git -C "$repo" show "$source_rev:$path" > "$dest"
  else
    test -f "$repo/$path" && test ! -L "$repo/$path"
    cp "$repo/$path" "$dest"
  fi
  test "$(git hash-object "$dest")" = "$expected"
}
materialize crates/warp-wasm/src/survey_schedule.rs de12eff79647a64ee0c75b1bc119f67d3e334248 "$tmp/survey_schedule.rs"
materialize vendor/world-engine/dependency.rs 66d4024db0e1fda890d0746a847b8b4a8790794a "$tmp/dependency.rs"
materialize vendor/sampo/crates/sampo-math/src/lib.rs ddf0ada5f14f5ff6e079c7a575410e38c95391e1 "$tmp/sampo/lib.rs"
materialize vendor/sampo/crates/sampo-math/src/integer.rs f0b5c87cdf7d79f1894d9086c133c4e9b302adcd "$tmp/sampo/integer.rs"
materialize vendor/sampo/crates/sampo-math/src/distance.rs 8f034b9203b8616e8de2e084d2c28a25972fa171 "$tmp/sampo/distance.rs"
cp "$root/adapter.rs" "$tmp/adapter.rs"
"${RUSTC:-rustc}" --edition=2024 -O --crate-name sampo_math --crate-type rlib "$tmp/sampo/lib.rs" -o "$tmp/libsampo_math.rlib"
"${RUSTC:-rustc}" --edition=2024 -O --extern sampo_math="$tmp/libsampo_math.rlib" "$tmp/adapter.rs" -o "$tmp/warp-schedule-native"
# Never overwrite an existing output, not even after a concurrent arrival.
( set -o noclobber; cat "$tmp/warp-schedule-native" > "$output" )
chmod u+x "$output"
printf 'WARP_SOURCE=%s SOURCE_MODE=%s\n' "$source_rev" "$mode"
"${RUSTC:-rustc}" --version
