#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo_root"

node scripts/verify-game-engine-pin.mjs

cargo fmt --all -- --check
cargo test --offline --workspace --all-targets
cargo clippy --offline --workspace --all-targets -- -D warnings
