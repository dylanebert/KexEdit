#!/usr/bin/env bash
set -eu

# Include both sides of moves so a source deletion cannot look like a docs edit.
changes=$(git diff --name-only --no-renames origin/1.0-beta...HEAD)
full=false
benchmark=false
while IFS= read -r path; do
    case "$path" in
        docs/*.md|benchmarks/rust-core/README.md) ;;
        benchmarks/rust-core/reference.ts|benchmarks/rust-core/baseline.jsonl) benchmark=true ;;
        *) full=true ;;
    esac
done <<< "$changes"

if $benchmark; then
    driver=benchmarks/rust-core/reference.ts
    bunx tsc --ignoreConfig --noEmit --strict --skipLibCheck --target esnext --moduleResolution bundler --types bun-types,@webgpu/types "$driver"
    bun "$driver" check
fi
if $full; then
    bun check
    bun run typecheck
    bun run test
    bunx playwright test --workers=1
fi
