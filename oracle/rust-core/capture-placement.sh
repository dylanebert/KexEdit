#!/usr/bin/env bash
set -euo pipefail
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
pin=$(mktemp -d)
trap 'rm -rf "$pin"' EXIT
git archive bcadf862 | tar -x -C "$pin"
ln -s "$PWD/node_modules" "$pin/node_modules"
mkdir -p "$pin/oracle/rust-core"
cp oracle/rust-core/{capture-placement,placement-cases,station-cases}.ts "$pin/oracle/rust-core/"
perl -i -pe 'BEGIN { $n = 0 } $n += s/^function stationsAtTicks\(/export function stationsAtTicks(/; END { die "expected exactly one stationsAtTicks definition\n" unless $n == 1 }' "$pin/src/presentation.ts"
(cd "$pin" && bun oracle/rust-core/capture-placement.ts)
