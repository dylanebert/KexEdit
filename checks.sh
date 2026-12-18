#!/usr/bin/env bash
set -euo pipefail

all='benchmark kernel authoring-rust application gpu browser'
authoring_targets=(./oracle/rust-core/{edit,envelope,legacy-document,v5,v6}-targets.check.ts)
saved_ride_targets=(./oracle/rust-core/saved-ride.check.ts)

select_checks() {
    local path benchmark= kernel= authoring= focus= application= gpu= browser=
    while IFS= read -r -d '' path; do
        case "$path" in
            README.md|docs/*.md|CONTRIBUTING.md|AGENTS.md|benchmarks/rust-core/README.md|\
            oracle/rust-core/*.md|tests/driven-policy/README.md|tests/resolved-march/README.md) ;;
            benchmarks/rust-core/reference.ts|benchmarks/rust-core/baseline.jsonl) benchmark=benchmark ;;
            tests/preload.ts) kernel=kernel; authoring=authoring-rust; application=application; gpu=gpu ;;
            src/authoring/preload.ts) printf '%s\n' "$all"; return ;;
            src/authoring/rust/*|oracle/rust-core/capture-v[56]-motion.ts|oracle/rust-core/saved-ride.check.ts|\
            oracle/rust-core/capture-legacy-ride.ts|oracle/rust-core/v1-v4-motion-reference.jsonl|\
            oracle/rust-core/v[56]-motion-reference.jsonl|oracle/rust-core/legacy-key-*.tsv) authoring=authoring-rust ;;
            src/authoring/legacy_keys.rs) kernel=kernel; authoring=authoring-rust; focus=focus ;;
            src/trajectory/kernel/*|src/authoring/*.rs|tests/driven-policy/*|tests/resolved-march/*|\
            oracle/rust-core/execution*|oracle/rust-core/check-execution-*|\
            oracle/rust-core/*spatial-*) kernel=kernel; focus=focus ;;
            oracle/rust-core/*)
                kernel=kernel; authoring=authoring-rust; focus=focus ;;
            src/*.gpu.test.ts) application=application; gpu=gpu ;;
            src/trajectory/*.test.ts|src/path/*.test.ts) focus=focus ;;
            src/*.test.ts) application=application ;;
            src/path/*.fixture.ts) benchmark=benchmark; focus=focus ;;
            src/trajectory/kernel.wasm.ts)
                benchmark=benchmark; kernel=kernel; focus=focus; browser=${browser:-browser-smoke} ;;
            src/trajectory/train.ts) application=application ;;
            src/trajectory/observe.ts)
                application=application; gpu=gpu; browser=browser ;;
            src/trajectory/*.ts|src/path/path.ts)
                benchmark=benchmark; kernel=kernel; application=application; gpu=gpu; browser=browser ;;
            tests/*.e2e.ts|tests/ride-fixture.ts|playwright.config.ts) browser=browser ;;
            src/authoring/first-drop.kex)
                benchmark=benchmark; application=application; gpu=gpu; browser=browser ;;
            src/authoring/*.ts)
                benchmark=benchmark; kernel=kernel; application=application; gpu=gpu; browser=browser ;;
            src/*.svelte|src/*.css|src/path/*.ts|src/timeline/*.ts|src/authoring/*.kex|\
            src/main.ts|src/page-subject.ts|src/ride.ts|src/world.ts|src/playback.ts|src/transport.ts|\
            src/presentation.ts|src/rider-view.ts|src/capability.ts)
                application=application; gpu=gpu; browser=browser ;;
            *) printf '%s\n' "$all"; return ;;
        esac
    done
    printf '%s\n' "$benchmark $kernel $authoring ${application:-$focus} $gpu $browser"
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
        saved_ride_pending=1
        for tier in "$@"; do
            printf '\n== %s ==\n' "$tier"
            case "$tier" in
                benchmark)
                    driver=benchmarks/rust-core/reference.ts
                    bunx tsc --ignoreConfig --noEmit --strict --skipLibCheck --target esnext --moduleResolution bundler --types bun-types,@webgpu/types "$driver"
                    bun "$driver" check ;;
                kernel)
                    # Compare to the shipped bytes; do not repair them during verification.
                    bun src/trajectory/kernel/build.ts --check
                    git diff --exit-code HEAD -- src/trajectory/kernel.wasm.ts src/trajectory/kernel/Cargo.lock
                    cargo test --locked --manifest-path src/trajectory/kernel/Cargo.toml --features policy-test --lib --tests
                    targets=(./tests/resolved-march/targets.check.ts)
                    for path in ./oracle/rust-core/*.check.ts; do
                        case " ${authoring_targets[*]} ${saved_ride_targets[*]} " in
                            *" $path "*) ;; # selected separately
                            *) targets+=("$path") ;;
                        esac
                    done
                    bun test --timeout 10000 "${targets[@]}" ;;
                authoring-rust)
                    cargo test --locked --manifest-path src/authoring/rust/Cargo.toml
                    bun test --timeout 10000 "${authoring_targets[@]}" ;;
                focus) bun test --path-ignore-patterns '**/*.gpu.test.ts' src/trajectory src/path oracle/rust-core tests/driven-policy tests/resolved-march ;;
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
            if [[ $saved_ride_pending == 1 && ( $tier == kernel || $tier == authoring-rust ) ]]; then
                bun test "${saved_ride_targets[@]}"
                saved_ride_pending=0
            fi
        done
        ;;
    *) echo 'Usage: bash checks.sh plan [BASE HEAD] | run [TIER ...]' >&2; exit 2 ;;
esac
