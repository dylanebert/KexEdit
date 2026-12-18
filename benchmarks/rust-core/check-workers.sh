#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
suite=benchmarks/rust-core
[[ $# == 2 ]] || { echo "usage: $0 {build|corrupt|measure} ARTIFACT_DIR" >&2; exit 2; }
out=$(realpath -m "$2")
export KEX_BENCH_FIXTURES="$out/fixtures"
native="$out/target/release/kexedit-release-bench"
wasm="$out/target/wasm32-unknown-unknown/release/kexedit-release-bench.wasm"

# Keep preparation out of the check deadlines and all measurements.
case $1 in
    build)
        NODE_ENV=production bun "$suite/generate.ts" "$KEX_BENCH_FIXTURES"
        args=(--locked --release --manifest-path "$suite/release/Cargo.toml" --target-dir "$out/target")
        cargo build "${args[@]}"
        cargo build "${args[@]}" --target wasm32-unknown-unknown
        ;;
    corrupt)
        reject() {
            local expected=$1 log status=0
            shift
            log=$(mktemp)
            "$@" >"$log" 2>&1 || status=$?
            if [[ $status != "$expected" ]] || ! grep -Fq 'job 1: tick speed differs at byte 44' "$log"; then
                cat "$log" >&2
                rm "$log"
                return 1
            fi
            grep -Fm1 'job 1: tick speed differs at byte 44' "$log"
            rm "$log"
        }
        reject 101 env KEX_BENCH_CORRUPT=1 "$native" workers
        reject 1 bun "$suite/worker-browser.js" "$wasm" corrupt
        ;;
    measure)
        "$native" workers
        # Pin to the first CPU already allowed by the caller, not an assumed CPU 0.
        cpus=$(taskset -pc "$$")
        cpus=${cpus##*: }
        KEX_BENCH_EXPECT_FALLBACK=1 taskset -c "${cpus%%[,-]*}" "$native" workers
        bun "$suite/worker-browser.js" "$wasm"
        ;;
    *) exit 2 ;;
esac
