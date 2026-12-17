#!/usr/bin/env bash
set -euo pipefail

kernel=src/trajectory/kernel
mutant=$(mktemp -d)
trap 'rm -rf "$mutant"' EXIT
cp "$kernel"/{Cargo.toml,Cargo.lock,*.rs} "$mutant/"
cp -r "$kernel/examples" "$mutant/"
python3 - "$mutant/execution.rs" <<'PY'
from pathlib import Path
import sys

path = Path(sys.argv[1])
source = path.read_text()
line = '        let restart = self.restart_chunk();'
assert source.count(line) == 1
path.write_text(source.replace(line, line + '\n        let restart = restart + usize::from(restart == 1);'))
PY

status=0
KEXEDIT_EXECUTION_MUTANT="$mutant" timeout 10s bun test \
    ./oracle/rust-core/execution-targets.check.ts -t 'execution boundary' > "$mutant/log" 2>&1 || status=$?
tee < "$mutant/log"
# A timeout, build error, or unexpected pass is not evidence of detection.
test "$status" = 1
for target in native wasm; do
    grep -F "AssertionError: $target boundary: first affected tick 2048: edited packed ticks differ from fresh" "$mutant/log"
done
