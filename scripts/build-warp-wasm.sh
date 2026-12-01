#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
cargo build --offline --locked --release --target wasm32-unknown-unknown -p warp-wasm
cp target/wasm32-unknown-unknown/release/warp_wasm.wasm src/lib/authority/warp_core.wasm
