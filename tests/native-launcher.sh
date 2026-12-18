#!/usr/bin/env bash
set -euo pipefail
launcher=$PWD/scripts/kexedit-native.sh
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp src/authoring/first-drop.kex "$work/ride.kex"
cd "$work"
# The caller can supply files, not executable code. No Bun is needed to solve.
mkdir -p src/authoring
printf '%s\n' '#!/bin/sh' 'touch ran-caller-bun' > bun
chmod +x bun
printf "throw Error('caller companion ran');\n" > src/authoring/presentation-companion.ts
if ! PATH=. "$launcher" solve ride.kex > solve; then
    echo 'Native project launcher needs Bun for an ordinary solve' >&2
    exit 1
fi
grep -Fxq 'Verdict: complete' solve
if PATH=. "$launcher" capture ride.kex --output ride.png > stdout 2> stderr; then
    echo 'Native project launcher accepted a caller-local Bun' >&2
    exit 1
fi
grep -q KEXEDIT_PRESENTATION_BUN stderr
[[ ! -s stdout && ! -e ride.png && ! -e ran-caller-bun ]]
