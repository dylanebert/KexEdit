#!/usr/bin/env bash
set -euo pipefail

# Chromium also creates a Unix socket in its temporary directory.
if [[ $1 == macos ]]; then export TMPDIR=/tmp; fi

run() { bunx playwright test --workers=1 "$@"; }
for subject in \
    'built first drop renders on the granted device and accepts input' \
    'built editor blocks readiness with missing adapter' \
    'built editor blocks readiness with rejected device'; do
    run tests/editor.e2e.ts --grep "$subject @host-editor$"
done
if [[ $1 == macos ]]; then
    run tests/host-view.e2e.ts --grep 'host view follows apply, undo and playback \(unisolated\)$'
fi
