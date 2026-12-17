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

# No positional file arguments: check default discovery of both publication suites.
time timeout 20s bun test -t '^native (packed|validation) '
