#!/bin/sh
set -eu
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
remap="--remap-path-prefix=${cargo_home%/}=cargo-home"
export CARGO_TARGET_WASM32_WASIP1_RUSTFLAGS="$remap"
export CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS="$remap"
exec cargo "$@"
