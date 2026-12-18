#!/usr/bin/env bash
set -euo pipefail
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
pin=$(mktemp -d)
trap 'rm -rf "$pin"' EXIT
# First revision with the host-independent station speed norm.
git archive 5221d57 | tar -x -C "$pin"
ln -s "$PWD/node_modules" "$pin/node_modules"
mkdir -p "$pin/oracle/rust-core"
cp oracle/rust-core/capture-displaced-observation.ts "$pin/oracle/rust-core/"
(cd "$pin" && bun oracle/rust-core/capture-displaced-observation.ts)
