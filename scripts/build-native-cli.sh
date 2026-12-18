#!/usr/bin/env bash
set -euo pipefail
CDPATH= cd "$(dirname "${BASH_SOURCE[0]}")/.."
manifest=src/authoring/rust/Cargo.toml
cargo build --locked --manifest-path "$manifest" --target-dir src/authoring/rust/target \
    --release --features cli --bin kexedit "$@"
