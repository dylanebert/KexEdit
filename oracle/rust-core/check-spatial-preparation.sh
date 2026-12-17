#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
kernel=src/trajectory/kernel
mutant="$scratch/mutant"
mkdir -p "$mutant/$kernel" "$mutant/oracle/rust-core"
tar -C "$kernel" --exclude=target -cf - . | tar -C "$mutant/$kernel" -xf -
cp oracle/rust-core/spatial-preparation-reference.tsv "$mutant/oracle/rust-core/"
python3 - "$mutant/$kernel/spatial.rs" <<'PY'
import pathlib
import sys

path = pathlib.Path(sys.argv[1])
source = path.read_text()
original = '(f64::from(distance(i)) - f64::from(distance(i - 1))).abs()'
assert source.count(original) == 1
path.write_text(source.replace(original, 'f64::from(distance(i)) - f64::from(distance(i - 1))'))
PY

time timeout 5s bash -euo pipefail -c '
    status=0
    output=$(cargo test --quiet --locked --manifest-path "$1/Cargo.toml" \
        --target-dir "$2" --test spatial_preparation reversal -- --exact 2>&1) || status=$?
    printf "%s\n" "$output"
    grep -Fq "reversal: cumulative distance by tick" <<< "$output"
    test "$status" -eq 101
' _ "$mutant/$kernel" "$scratch/mutant-target"

time timeout 20s cargo test --quiet --locked --manifest-path "$kernel/Cargo.toml" \
    --target-dir "$scratch/candidate-target" --test spatial_preparation
