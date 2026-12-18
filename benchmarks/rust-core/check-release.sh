#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export NODE_ENV=production
suite=benchmarks/rust-core
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
export KEX_BENCH_FIXTURES="$out/fixtures"
bun "$suite/generate.ts" "$KEX_BENCH_FIXTURES"
bun build "$suite/release.ts" --target=bun --minify --outfile="$out/release.js" >&2
manifest="$suite/release/Cargo.toml"
target=$(realpath -m "${CARGO_TARGET_DIR:-$suite/release/target}")
cargo build --locked --release --manifest-path "$manifest" --target-dir "$target"
cargo build --locked --release --manifest-path "$manifest" --target-dir "$target" --target wasm32-unknown-unknown
native="$target/release/kexedit-release-bench"
wasm=(bun "$out/release.js" "$target/wasm32-unknown-unknown/release/kexedit-release-bench.wasm")

if [[ ${1:-} == sample && $# == 2 ]]; then
    timeout 60s "$native" sample "$2"
    timeout 60s "${wasm[@]}" sample "$2"
    exit
fi
if [[ ${1:-} == measure && $# == 1 ]]; then
    for round in {1..5}; do
        for case in short-full short-edited-full short-incremental long-full long-edited-full long-incremental long-direct; do
            "$native" measure "$case"
            "${wasm[@]}" measure "$case"
        done
    done
    exit
fi
[[ $# == 0 ]] || { echo "usage: $0 [sample CASE | measure]" >&2; exit 2; }

reject_no_op() {
    local expected=$1 target=$2 status=0
    shift 2
    timeout 7s "$@" check-no-op > "$out/$target.log" 2>&1 || status=$?
    if [[ $status != "$expected" ]] || ! grep -Fq 'short incremental edit: no-op, published poses did not change' "$out/$target.log"; then
        printf '%s: expected a no-op failure, got exit %s\n' "$target" "$status" >&2
        cat "$out/$target.log" >&2
        return 1
    fi
}
reject_no_op 101 native "$native"
reject_no_op 1 wasm "${wasm[@]}"
timeout 30s "$native" check
timeout 30s "${wasm[@]}" check
printf 'Native and standalone WASM: no-op rejected; seven workloads and row 2047 passed.\n'
