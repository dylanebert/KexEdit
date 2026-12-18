#!/usr/bin/env bash
set -euo pipefail

kernel=src/trajectory/kernel
mutant=$(mktemp -d)
trap 'rm -rf "$mutant"' EXIT
cp "$kernel"/{Cargo.toml,Cargo.lock,*.rs} "$mutant/"
cp -r "$kernel/examples" "$mutant/"
mode=${1:-boundary}
case "$mode" in
    boundary)
        filter='execution boundary'
        diagnostic='boundary: first affected tick 2048: edited packed ticks differ from fresh' ;;
    rejected-edit)
        filter='execution guard capacity at zero'
        diagnostic='capacity at zero: probe failed: next march: restart 0, steps 6; expected restart 1, steps 2' ;;
    *) exit 2 ;;
esac
python3 - "$mutant/execution.rs" "$mode" <<'PY'
from pathlib import Path
import sys

path = Path(sys.argv[1])
source = path.read_text()
if sys.argv[2] == 'boundary':
    line = '        let restart = self.restart_chunk();'
    replacement = line + '\n        let restart = restart + usize::from(restart == 1);'
else:
    line = '        if next > self.tick_capacity {'
    replacement = line + '\n            self.invalidate_from(from);'
assert source.count(line) == 1
path.write_text(source.replace(line, replacement))
PY

status=0
KEXEDIT_EXECUTION_MUTANT="$mutant" timeout 10s bun test \
    ./oracle/rust-core/execution-targets.check.ts -t "$filter" > "$mutant/log" 2>&1 || status=$?
tee < "$mutant/log"
# A timeout, build error, or unexpected pass is not evidence of detection.
test "$status" = 1
for target in native wasm; do
    grep -F "AssertionError: $target $diagnostic" "$mutant/log"
done
