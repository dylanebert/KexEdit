#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
export scratch
kernel=src/trajectory/kernel
export kernel

# An isolated copy and target keep the mutation out of the candidate build.
mkdir "$scratch/mutant"
tar -C "$kernel" --exclude=target -cf - . | tar -C "$scratch/mutant" -xf -
python3 - "$scratch/mutant/publication.rs" <<'PY'
import pathlib
import sys

path = pathlib.Path(sys.argv[1])
source = path.read_text()
anchor = '                rows.push(Row::pack(next, input));'
assert source.count(anchor) == 1
path.write_text(source.replace(anchor, '''                if tick > 0 {
                    rows[tick] = Row::pack(state, input);
                }
''' + anchor))
PY

time timeout 5s bash -euo pipefail -c '
    cargo build --quiet --locked --manifest-path "$scratch/mutant/Cargo.toml" \
        --target-dir "$scratch/mutant-target" --release --features policy-test --example packed_prefix
    status=0
    output=$(bun oracle/rust-core/packed-native.check.ts "$scratch/mutant-target/release/examples/packed_prefix" changing 2>&1) || status=$?
    printf "%s\n" "$output" | grep -F "native changing: tick 1 lane omega"
    test "$status" -eq 1
'

mkdir "$scratch/header-swap"
tar -C "$kernel" --exclude=target -cf - . | tar -C "$scratch/header-swap" -xf -
python3 - "$scratch/header-swap/examples/packed_prefix.rs" <<'PY'
import pathlib
import sys

path = pathlib.Path(sys.argv[1])
source = path.read_text()
anchor = '            c.friction,\n            c.drag,'
assert source.count(anchor) == 1
path.write_text(source.replace(anchor, '            c.drag,\n            c.friction,'))
PY

time timeout 5s bash -euo pipefail -c '
    cargo build --quiet --locked --manifest-path "$scratch/header-swap/Cargo.toml" \
        --target-dir "$scratch/header-swap-target" --release --features policy-test --example packed_prefix
    status=0
    output=$(bun oracle/rust-core/packed-native.check.ts "$scratch/header-swap-target/release/examples/packed_prefix" changing 2>&1) || status=$?
    printf "%s\n" "$output" | grep -F "native changing: header"
    test "$status" -eq 1
'

time timeout 20s bash -euo pipefail -c '
    cargo build --quiet --locked --manifest-path "$kernel/Cargo.toml" \
        --target-dir "$scratch/candidate-target" --release --features policy-test --example packed_prefix
    bun oracle/rust-core/packed-native.check.ts "$scratch/candidate-target/release/examples/packed_prefix"
'
