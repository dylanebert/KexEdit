#!/usr/bin/env bash
set -eu

# Include both sides of moves so a source deletion cannot look like a docs edit.
changes=$(git diff --name-only --no-renames origin/1.0-beta...HEAD)
full=false
benchmark=false
core=false
authoring=false
while IFS= read -r path; do
    case "$path" in
        docs/*.md|benchmarks/rust-core/README.md) ;;
        benchmarks/rust-core/reference.ts|benchmarks/rust-core/baseline.jsonl) benchmark=true ;;
        src/authoring/rust/*.rs|src/authoring/rust/Cargo.toml|src/authoring/rust/Cargo.lock|src/authoring/rust/.gitignore) authoring=true; core=true ;;
        src/authoring/*.rs|src/trajectory/kernel/*.rs|src/trajectory/kernel/Cargo.toml|src/trajectory/kernel/Cargo.lock|\
        oracle/rust-core/*|tests/driven-policy/*|tests/resolved-march/*) core=true ;;
        src/trajectory/kernel/build.ts|src/trajectory/kernel.wasm.ts) core=true; full=true ;;
        *) full=true ;;
    esac
done <<< "$changes"

if $benchmark; then
    driver=benchmarks/rust-core/reference.ts
    bunx tsc --ignoreConfig --noEmit --strict --skipLibCheck --target esnext --moduleResolution bundler --types bun-types,@webgpu/types "$driver"
    bun "$driver" check
fi
if $authoring; then
    cargo test --locked --manifest-path src/authoring/rust/Cargo.toml
fi
if $core; then
    # Only the generated module ships. Never refresh a stale artifact during verification.
    bun src/trajectory/kernel/build.ts --check
    git diff --exit-code HEAD -- src/trajectory/kernel.wasm.ts src/trajectory/kernel/Cargo.lock
    cargo test --locked --manifest-path src/trajectory/kernel/Cargo.toml --features policy-test --lib --tests
    bun test --timeout 10000 ./tests/resolved-march/targets.check.ts ./oracle/rust-core/*.check.ts
    if ! $full; then
        bun test oracle/rust-core tests/driven-policy tests/resolved-march
    fi
fi
if $full; then
    bun check
    bun run typecheck
    bun run test
    bunx playwright test --workers=1
fi
