#!/usr/bin/env bash
set -euo pipefail

all='benchmark rust application gpu browser'

select_checks() {
    local path benchmark= rust= application= gpu= browser=
    while IFS= read -r -d '' path; do
        case "$path" in
            docs/*.md|CONTRIBUTING.md|AGENTS.md|benchmarks/rust-core/README.md) ;;
            benchmarks/rust-core/reference.ts|benchmarks/rust-core/baseline.jsonl) benchmark=benchmark ;;
            oracle/rust-core/*|tests/driven-policy/*|tests/resolved-march/*)
                rust=rust; application=application ;;
            src/trajectory/kernel/*|src/trajectory/kernel.wasm.ts|src/authoring/rust/*|src/authoring/*.rs|src/trajectory/*.ts)
                rust=rust; application=application; gpu=gpu; browser=${browser:-browser-smoke} ;;
            src/*.gpu.test.ts) application=application; gpu=gpu ;;
            src/*.test.ts) application=application ;;
            tests/*.e2e.ts|tests/preload.ts|tests/ride-fixture.ts|playwright.config.ts) browser=browser ;;
            src/path/path.ts|src/authoring/*.ts)
                rust=rust; application=application; gpu=gpu; browser=browser ;;
            src/*.svelte|src/*.css|src/path/*.ts|src/timeline/*.ts|src/authoring/*.kex|\
            src/main.ts|src/page-subject.ts|src/ride.ts|src/world.ts|src/playback.ts|src/transport.ts|\
            src/presentation.ts|src/rider-view.ts|src/capability.ts)
                application=application; gpu=gpu; browser=browser ;;
            *) printf '%s\n' "$all"; return ;;
        esac
    done
    printf '%s\n' "$benchmark $rust $application $gpu $browser"
}

case "${1:-}" in
    plan)
        # Both endpoints of a rename count. Empty or unavailable endpoints qualify everything.
        if [[ -n ${2:-} && -n ${3:-} ]] &&
            base=$(git rev-parse --verify -q "${2}^{commit}") &&
            head=$(git rev-parse --verify -q "${3}^{commit}") &&
            plan=$(git diff --name-only --no-renames -z "$base" "$head" -- | select_checks); then
            printf '%s\n' "$plan"
        else
            printf '%s\n' "$all"
        fi
        ;;
    run)
        shift
        for tier in "$@"; do
            printf '\n== %s ==\n' "$tier"
            case "$tier" in
                benchmark)
                    driver=benchmarks/rust-core/reference.ts
                    bunx tsc --ignoreConfig --noEmit --strict --skipLibCheck --target esnext --moduleResolution bundler --types bun-types,@webgpu/types "$driver"
                    bun "$driver" check ;;
                rust)
                    # Compare to the shipped bytes; do not repair them during verification.
                    bun src/trajectory/kernel/build.ts --check
                    git diff --exit-code HEAD -- src/trajectory/kernel.wasm.ts src/trajectory/kernel/Cargo.lock
                    cargo test --locked --manifest-path src/authoring/rust/Cargo.toml
                    cargo test --locked --manifest-path src/trajectory/kernel/Cargo.toml --features policy-test --lib --tests
                    bun test --timeout 10000 ./tests/resolved-march/targets.check.ts ./oracle/rust-core/*.check.ts ;;
                application)
                    bash tests/check-selection.sh
                    bun check
                    bun run typecheck
                    bun run test --path-ignore-patterns '**/*.gpu.test.ts' ;;
                gpu) bun test .gpu.test.ts ;;
                browser-smoke) bunx playwright test --workers=1 --grep @shipped-kernel ;;
                browser) bunx playwright test --workers=1 ;;
                *) echo "Unknown check tier: $tier" >&2; exit 2 ;;
            esac
        done
        ;;
    *) echo 'Usage: bash checks.sh plan [BASE HEAD] | run [TIER ...]' >&2; exit 2 ;;
esac
