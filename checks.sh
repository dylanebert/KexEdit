#!/usr/bin/env bash
set -euo pipefail

all='selection benchmark release-benchmark kernel authoring-rust native-cli view-wasm application gpu browser blender-package'
authoring_targets=(./oracle/rust-core/{edit,envelope,legacy-document,v5,v6}-targets.check.ts)
saved_ride_targets=(./oracle/rust-core/saved-ride.check.ts)

case "${1:-}" in
    plan)
        # Both endpoints of a rename count. Empty or unavailable endpoints qualify everything.
        if [[ -n ${2:-} && -n ${3:-} ]] &&
            base=$(git rev-parse --verify -q "${2}^{commit}") &&
            head=$(git rev-parse --verify -q "${3}^{commit}") &&
            source "$(dirname "${BASH_SOURCE[0]}")/checks-plan.sh" &&
            plan=$(git diff --name-only --no-renames -z "$base" "$head" -- | select_checks); then
            # A selector regression must not be able to skip its own contracts.
            status=0
            git diff --quiet --no-renames "$base" "$head" -- \
                ':(top)checks-plan.sh' ':(top)tests/check-selection.sh' || status=$?
            if (( status > 1 )); then
                printf '%s\n' "$all"
            elif (( status == 1 )) && [[ " $plan " != *' selection '* ]]; then
                printf 'selection %s\n' "$plan"
            else
                printf '%s\n' "$plan"
            fi
        else
            printf '%s\n' "$all"
        fi
        ;;
    run|run-local)
        mode=$1
        shift
        saved_ride_pending=1
        for tier in "$@"; do
            if [[ $mode == run-local && $tier == blender-package && $(uname -s):$(uname -m) != Linux:x86_64 ]]; then
                echo 'Deferred blender-package: runs in Linux x64 hosted CI (test and release).' >&2
                continue
            fi
            printf '\n== %s ==\n' "$tier"
            case "$tier" in
                selection) bash tests/check-selection.sh ;;
                benchmark)
                    driver=benchmarks/rust-core/reference.ts
                    bunx tsc --ignoreConfig --noEmit --strict --skipLibCheck --target esnext --moduleResolution bundler --types bun-types,@webgpu/types "$driver"
                    bun "$driver" check ;;
                release-benchmark) bash benchmarks/rust-core/check-release.sh ;;
                kernel)
                    # Compare to the shipped bytes; do not repair them during verification.
                    bun src/trajectory/kernel/build.ts --check
                    git diff --exit-code HEAD -- src/trajectory/kernel.wasm.ts src/trajectory/kernel/Cargo.lock
                    cargo test --locked --manifest-path src/trajectory/kernel/Cargo.toml --features policy-test --lib --tests
                    targets=(./tests/resolved-march/targets.check.ts)
                    for path in ./oracle/rust-core/*.check.ts; do
                        case " ${authoring_targets[*]} ${saved_ride_targets[*]} ./oracle/rust-core/view-wasm.check.ts " in
                            *" $path "*) ;; # selected separately
                            *) targets+=("$path") ;;
                        esac
                    done
                    KEXEDIT_BATCH_PUBLICATION=1 bun test --timeout 10000 "${targets[@]}" ;;
                authoring-rust)
                    cargo test --locked --manifest-path src/authoring/rust/Cargo.toml
                    bun test --timeout 10000 "${authoring_targets[@]}" ;;
                native-cli)
                    manifest=src/authoring/rust/Cargo.toml
                    target=${CARGO_TARGET_DIR:-$PWD/src/authoring/rust/target}
                    cargo test --locked --manifest-path "$manifest" --target-dir "$target" --features cli --bin kexedit
                    cargo test --locked --manifest-path "$manifest" --target-dir "$target" --features cli --test live_socket
                    cargo build --locked --manifest-path "$manifest" --target-dir "$target" --release --features cli --bin kexedit
                    bun tests/cli-contract.ts native -- "$(cd "$target" && pwd)/release/kexedit" ;;
                focus) bun test --path-ignore-patterns '**/*.gpu.test.ts' src/trajectory src/path oracle/rust-core tests/driven-policy tests/resolved-march ;;
                application)
                    bun check
                    bun run typecheck
                    bun run test --path-ignore-patterns '**/*.gpu.test.ts' ;;
                view-wasm)
                    bun run build:view
                    KEXEDIT_VIEW_ARTIFACT=src/authoring/rust/target/wasm32-unknown-unknown/release/kexedit_view.wasm \
                        bun test ./oracle/rust-core/view-wasm.check.ts ./src/view-scene.check.ts ;;
                gpu)
                    bun run build:view
                    bun test .gpu.test.ts ;;
                browser-smoke) bunx playwright test --workers=1 --grep @shipped-kernel ;;
                browser) bunx playwright test --workers=1 ;;
                blender-package) (
                    work=$(mktemp -d)
                    trap 'rm -rf "$work"' EXIT
                    bash scripts/package-release.sh "$work/release"
                ) ;;
                *) echo "Unknown check tier: $tier" >&2; exit 2 ;;
            esac
            if [[ $saved_ride_pending == 1 && ( $tier == kernel || $tier == authoring-rust ) ]]; then
                bun test "${saved_ride_targets[@]}"
                saved_ride_pending=0
            fi
        done
        ;;
    *) echo 'Usage: bash checks.sh plan [BASE HEAD] | {run|run-local} [TIER ...]' >&2; exit 2 ;;
esac
