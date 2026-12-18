#!/bin/sh
set -eu
output=$(realpath -m "${1:-/tmp/kexedit_path.zip}")
if [ -n "${CARGO_TARGET_DIR:-}" ]; then
    CARGO_TARGET_DIR=$(realpath -m "$CARGO_TARGET_DIR")
fi
cd "$(dirname "$0")"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
[ "$(uname -s):$(uname -m)" = Linux:x86_64 ] || { echo 'Linux x64 required' >&2; exit 1; }
target=${CARGO_TARGET_DIR:-../src/authoring/rust/target}
cargo rustc --locked --release --manifest-path ../src/authoring/rust/Cargo.toml \
    --target-dir "$target" --features ffi --lib --crate-type cdylib
zip -j "$stage/kexedit_path.zip" extension/__init__.py extension/live.py extension/worker.py \
    extension/blender_manifest.toml native.py "$target/release/libkexedit_authoring.so"
mv "$stage/kexedit_path.zip" "$output"
