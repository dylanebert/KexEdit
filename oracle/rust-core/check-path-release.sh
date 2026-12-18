#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
kernel=src/trajectory/kernel
mutant=$(mktemp -d)
trap 'rm -rf "$mutant"' EXIT
cp -r "$kernel"/{Cargo.toml,Cargo.lock,*.rs,examples} "$mutant/"
python3 - "$mutant/path_execution.rs" <<'PY'
from pathlib import Path
import sys

file = Path(sys.argv[1])
source = file.read_text()
site = 'Err(PreparationFailure::Overflow(count)) => {'
assert source.count(site) == 1
file.write_text(source.replace(site, site + '''
                    if let Some(path) = &mut self.active {
                        path.poses[0][0] = 1.0;
                    }'''))
PY
status=0
KEXEDIT_PATH_MUTANT="$mutant" timeout 10s bun test ./oracle/rust-core/path-targets.check.ts \
    --test-name-pattern '^release path (native|wasm) pass$' > "$mutant/log" 2>&1 || status=$?
if [[ $status != 1 ]] || ! grep -F 'native pass retained: retained/readback: pose 0 x' "$mutant/log" ||
    ! grep -F 'wasm pass retained: retained/readback: pose 0 x' "$mutant/log"; then
    tee < "$mutant/log" >&2
    exit 1
fi
