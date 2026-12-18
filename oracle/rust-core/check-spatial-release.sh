#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir "$scratch/mutant"
tar -C src/trajectory/kernel --exclude=target -cf - . | tar -C "$scratch/mutant" -xf -
python3 - "$scratch/mutant/spatial.rs" <<'PY'
import pathlib
import sys

path = pathlib.Path(sys.argv[1])
source = path.read_text()
original = '        write(i, p, slerp(q0, q1, u).map(|x| x as f32));'
assert source.count(original) == 1
path.write_text(source.replace(original, '''        let mut p = p;
        if i == 1 && s < sigma[sigma.len() - 1] {
            p[0] += 0.125;
        }
''' + original))
PY

time timeout 10s bash -euo pipefail -c '
    status=0
    output=$(KEXEDIT_SPATIAL_MUTANT="$1" bun test ./oracle/rust-core/spatial-poses.check.ts \
        --test-name-pattern "sign-flipped quarter-roll" 2>&1) || status=$?
    printf "%s\n" "$output"
    for target in native wasm; do
        grep -Fq "$target sign-flipped quarter-roll station 1 (0.5 m) position[0]: 0.125 vs 0" <<< "$output"
    done
    test "$status" -eq 1
' _ "$scratch/mutant"

time timeout 60s bash -euo pipefail -c '
    bun test ./oracle/rust-core/spatial-poses.check.ts ./oracle/rust-core/spatial-browser.check.ts \
        ./src/trajectory/wasm.test.ts
    bun src/trajectory/kernel/build.ts --check
'
