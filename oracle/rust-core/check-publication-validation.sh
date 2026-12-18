#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
export scratch
kernel=src/trajectory/kernel
mkdir "$scratch/mutant"
tar -C "$kernel" --exclude=target -cf - . | tar -C "$scratch/mutant" -xf -
python3 - "$scratch/mutant/publication.rs" <<'PY'
import pathlib
import sys

path = pathlib.Path(sys.argv[1])
source = path.read_text()
anchor = 'let end_tick = rows.len() - 1;'
assert source.count(anchor) == 1
path.write_text(source.replace(anchor, 'let end_tick = 0;'))
PY

time timeout 5s bash -euo pipefail -c '
    cargo build --quiet --locked --manifest-path "$scratch/mutant/Cargo.toml" \
        --target-dir "$scratch/mutant-target" --release --features policy-test --example packed_prefix
    status=0
    output=$(KEXEDIT_PACKED_NATIVE_BINARY="$scratch/mutant-target/release/examples/packed_prefix" \
        bun test ./oracle/rust-core/packed-native.check.ts -t "native packed changing$" 2>&1) || status=$?
    printf "%s\n" "$output" | grep -Fx "AssertionError: native changing: unexpected output: changing error trajectory endTick: expected the last emitted tick 3, got 0"
    test "$status" -eq 1
'

mkdir "$scratch/reserved-mutant"
tar -C "$kernel" --exclude=target -cf - . | tar -C "$scratch/reserved-mutant" -xf -
python3 - "$scratch/reserved-mutant/publication.rs" <<'PY'
import pathlib
import sys

path = pathlib.Path(sys.argv[1])
source = path.read_text()
anchor = 'if x != 0.0 || y != 0.0 {'
assert source.count(anchor) == 1
path.write_text(source.replace(anchor, 'if y != 0.0 {'))
PY

time timeout 5s bash -euo pipefail -c '
    cargo build --quiet --locked --manifest-path "$scratch/reserved-mutant/Cargo.toml" \
        --target-dir "$scratch/reserved-target" --release --features policy-test --example validate_prefix
    status=0
    output=$(KEXEDIT_VALIDATE_NATIVE_BINARY="$scratch/reserved-target/release/examples/validate_prefix" \
        bun test ./oracle/rust-core/publication-validation.check.ts -t "native validation .* reserved lane$" 2>&1) || status=$?
    printf "%s\n" "$output" | grep -F "(fail) native validation first reserved lane"
    printf "%s\n" "$output" | grep -F "trajectory reserved: tick 0 reserved lanes are 3, 0"
    printf "%s\n" "$output" | grep -F "(pass) native validation second reserved lane"
    test "$status" -eq 1
'

time timeout 20s bun test ./oracle/rust-core/{packed-native,publication-validation}.check.ts
