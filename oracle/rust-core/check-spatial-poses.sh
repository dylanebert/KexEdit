#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
kernel=src/trajectory/kernel
mutant="$scratch/mutant"
mkdir -p "$mutant"
tar -C "$kernel" --exclude=target -cf - . | tar -C "$mutant" -xf -
python3 - "$mutant/spatial.rs" <<'PY'
import pathlib
import sys

path = pathlib.Path(sys.argv[1])
source = path.read_text()
original = "        if k < last && end_sigma(k) == s && span(k + 1) > span(k) + 1 {\n            k += 1;\n        }\n"
assert source.count(original) == 1
path.write_text(source.replace(original, ""))
PY

time timeout 5s bash -euo pipefail -c '
    status=0
    output=$(cargo test --quiet --locked --manifest-path "$1/Cargo.toml" \
        --target-dir "$2" --test spatial_poses departing_frame -- --exact 2>&1) || status=$?
    printf "%s\n" "$output"
    grep -Fq "gap station 2 (1 m) rotation" <<< "$output"
    test "$status" -eq 101
    cargo build --quiet --locked --manifest-path "$1/Cargo.toml" \
        --target-dir "$2" --example spatial_poses
    status=0
    output=$(KEXEDIT_SPATIAL_POSES_BINARY="$2/debug/examples/spatial_poses" \
        bun test ./oracle/rust-core/spatial-poses.check.ts --test-name-pattern "native gap" 2>&1) || status=$?
    printf "%s\n" "$output"
    grep -Fq "native gap station 2 (1 m) rotation[2]" <<< "$output"
    test "$status" -eq 1
' _ "$mutant" "$scratch/mutant-target"

time timeout 30s bash -euo pipefail -c '
    cargo test --quiet --locked --manifest-path "$1/Cargo.toml" \
        --target-dir "$2" --test spatial_poses --test spatial_preparation
    bun test ./oracle/rust-core/spatial-poses.check.ts
    bun src/trajectory/kernel/build.ts --check
    bun test src/trajectory/execution.test.ts src/trajectory/wasm.test.ts
' _ "$kernel" "$scratch/candidate-target"
