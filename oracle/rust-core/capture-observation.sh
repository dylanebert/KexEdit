#!/usr/bin/env bash
set -euo pipefail
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
pin=$(mktemp -d)
trap 'rm -rf "$pin"' EXIT
git archive bcadf862 | tar -x -C "$pin"
ln -s "$PWD/node_modules" "$pin/node_modules"
mkdir -p "$pin/oracle/rust-core"
cp oracle/rust-core/capture-observation.ts "$pin/oracle/rust-core/"
# Expose the pinned CLI's private extrema helper without changing its arithmetic.
perl -i -pe 'BEGIN { $n = 0 } $n += s/^function solvedExtremes\(/export function solvedExtremes(/; END { die "expected one solvedExtremes definition\n" unless $n == 1 }' "$pin/src/authoring/verbs.ts"
(cd "$pin" && bun oracle/rust-core/capture-observation.ts)
