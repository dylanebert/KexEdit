#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir "$scratch/source"
tar -C src/trajectory/kernel --exclude=target -cf - . | tar -C "$scratch/source" -xf -
python3 - "$scratch/source/publication.rs" <<'PY'
import pathlib
import sys

path = pathlib.Path(sys.argv[1])
source = path.read_text()
anchor = '                rows.push(Row::pack(next, input));'
assert source.count(anchor) == 1
path.write_text(source.replace(anchor, anchor + '''
                if tick == 0 {
                    rows.last_mut().unwrap().omega[2] += 1.0;
                }'''))
PY

# The mutant still validates, and the test checks the unchanged endpoint
# before comparing the interior. Each release target has an isolated cache.
export KEXEDIT_PUBLICATION_MUTANT="$scratch/source"
time timeout 10s bash -euo pipefail -c '
    for target in native wasm; do
        (status=0
        output=$(bun test ./oracle/rust-core/publication-targets.check.ts -t "^$target publication changing$" 2>&1) || status=$?
        printf "%s\n" "$output"
        grep -F "$target changing: tick 1 lane omega (float " <<< "$output"
        test "$status" -eq 1) &
        pids+=("$!")
    done
    failed=0
    for pid in "${pids[@]}"; do wait "$pid" || failed=1; done
    exit "$failed"
'
unset KEXEDIT_PUBLICATION_MUTANT KEX_ORACLE_ADAPTER

time timeout 60s bun test ./oracle/rust-core/publication-targets.check.ts ./oracle/rust-core/execution.test.ts
