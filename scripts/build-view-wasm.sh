#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
root=src/authoring/rust
wrapper=./scripts/view-rustc.sh
# Include the wrapper contents in Cargo's fingerprint, not its checkout path.
read -r fingerprint _ < <(cksum < "$wrapper")
KEXEDIT_VIEW_BUILD_ROOT=$(pwd -P) RUSTC_WRAPPER="$wrapper" \
    CARGO_ENCODED_RUSTFLAGS=$(printf '%s\x1f%s' '-Cstrip=symbols' "--cfg=kexedit_view_wrapper_$fingerprint") \
    cargo build --locked --release --manifest-path "$root/Cargo.toml" --target-dir "$root/target" \
    --target wasm32-unknown-unknown --no-default-features --features view --bin kexedit_view
