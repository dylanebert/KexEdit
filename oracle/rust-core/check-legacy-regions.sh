#!/usr/bin/env bash
set -euo pipefail

kernel=src/trajectory/kernel
target=${CARGO_TARGET_DIR:-$kernel/target}
driver=$(mktemp)
trap 'rm -f "$driver"' EXIT
cargo build --locked --release --manifest-path "$kernel/Cargo.toml" --target-dir "$target" --features policy-test
rustc --edition 2021 -C panic=abort -O oracle/rust-core/legacy_regions.rs -o "$driver" \
    --extern kexedit_trajectory_kernel="$target/release/libkexedit_trajectory_kernel.rlib" \
    -L "dependency=$target/release/deps"
"$driver"
