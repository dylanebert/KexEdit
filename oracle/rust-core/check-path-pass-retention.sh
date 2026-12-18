#!/usr/bin/env bash
set -euo pipefail

kernel=src/trajectory/kernel
oracle=oracle/rust-core
mutant=$(mktemp -d)
trap 'rm -rf "$mutant"' EXIT
mkdir -p "$mutant/$kernel/tests" "$mutant/$oracle"
cp "$kernel"/{Cargo.toml,Cargo.lock,*.rs} "$mutant/$kernel/"
cp -r "$kernel/examples" "$mutant/$kernel/"
cp "$kernel/tests/path_pass.rs" "$mutant/$kernel/tests/"
cp "$oracle"/path-{pass,dirty}-{cases,reference}.tsv "$mutant/$oracle/"
python3 - "$mutant/$kernel/path_execution.rs" <<'PY'
from pathlib import Path
import sys

path = Path(sys.argv[1])
source = path.read_text()
line = '            Err(PreparationFailure::Overflow(count)) => {'
assert source.count(line) == 1
path.write_text(source.replace(line, line + '''
                if let Some(path) = &mut self.active {
                    path.generation += 1;
                }'''))
PY

status=0
CARGO_TARGET_DIR="$mutant/target" timeout 5s cargo test --locked --manifest-path "$mutant/$kernel/Cargo.toml" \
    --features policy-test --test path_pass path_pass_matches_pin -- --exact > "$mutant/log" 2>&1 || status=$?
tee < "$mutant/log"
test "$status" = 101
grep -F 'assertion `left == right` failed: retained: generation' "$mutant/log"
