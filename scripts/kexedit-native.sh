#!/bin/bash
set -euo pipefail
script=${BASH_SOURCE[0]}
[[ $script == */* ]] || script=./$script
root=$(CDPATH= cd -P -- "${script%/*}/.." && pwd -P)
cli=$root/src/authoring/rust/target/release/kexedit
if [[ ! -x $cli ]]; then
    echo 'Native CLI not built; run bash scripts/build-native-cli.sh from the checkout.' >&2
    exit 1
fi
# The binary uses these only for capture and host --view. A relative PATH
# entry is not a trusted location for executable code.
bun=$(cd "$root" && type -P bun) || bun=
export KEXEDIT_PRESENTATION_BUN=$bun
export KEXEDIT_PRESENTATION_COMPANION=$root/src/authoring/presentation-companion.ts
exec "$cli" "$@"
