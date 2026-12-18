# Sourced by checks.sh; reads NUL-separated changed paths from Git.
select_checks() {
    local path benchmark= release_benchmark= kernel= authoring= native_cli= native_presentation= view_wasm= focus= application= gpu= browser= blender_package=
    local macos= windows= mac_presentation= windows_presentation=
    while IFS= read -r -d '' path; do
        if [[ $hosted == true ]]; then
            case "$path" in
                index.html|vite.config.ts|package.json|bun.lock|.bun-version|playwright.config.ts|\
                tests/editor.e2e.ts|tests/ride-fixture.ts|tests/headless-device.ts|tests/check-host-browser.ts|\
                scripts/build-view-wasm.sh|src/authoring/view-*.ts|\
                src/authoring/rust/Cargo.*|src/authoring/rust/src/bin/kexedit_view.rs|\
                src/authoring/first-drop.kex|src/*.svelte|src/*.css|\
                src/main.ts|src/page-subject.ts|src/capability.ts|src/world.ts|src/ride.ts|\
                src/ride-selection.ts|src/playback.ts|src/transport.ts|src/presentation.ts|src/rider-view.ts|\
                src/path/path.ts|src/path/placement.ts|src/path/segments.ts|src/path/view.ts|src/timeline/*.ts|\
                src/trajectory/trajectory.ts|src/trajectory/transport.ts|src/authoring/prescriptions.ts)
                    mac_presentation=presentation-macos; windows_presentation=presentation-windows ;;
                scripts/view-rustc.sh|scripts/build-native-cli.sh|scripts/kexedit-native.sh|scripts/native-inspection.ts|\
                tests/native-cli.ts|tests/host-view.e2e.ts|\
                tests/capture-device-companion.ts|src/authoring/capture*.ts|src/authoring/host-view*.ts|\
                src/authoring/preload.ts|src/authoring/presentation-companion.ts|\
                src/authoring/rust/src/bin/kexedit/capture.rs|src/authoring/rust/src/bin/kexedit/live.rs|\
                src/authoring/rust/src/bin/kexedit/viewer.rs|src/authoring/rust/src/bin/kexedit/presentation.rs|\
                src/authoring/rust/src/bin/kexedit/directory.rs|src/authoring/rust/src/bin/kexedit/file_edit.rs|\
                src/authoring/rust/src/bin/kexedit/main.rs|src/authoring/rust/src/bin/kexedit/offset.rs)
                    mac_presentation=presentation-macos ;;
            esac
            case "$path" in
                docs/cli-contract.md|tests/cli-contract.ts|tests/cli-contract-results.json|scripts/native-inspection.ts|\
                src/authoring/first-drop.kex|src/authoring/shape-definitions.ts|\
                src/authoring/rust/Cargo.*|src/trajectory/kernel/Cargo.*|scripts/test-named.sh|\
                src/authoring/rust/src/edit.rs|src/authoring/rust/src/save.rs|\
                src/authoring/rust/src/lane_document.rs|src/authoring/rust/src/state.rs|\
                src/authoring/rust/src/json.rs|src/authoring/rust/src/envelope.rs|\
                src/authoring/rust/src/saved_ride.rs|src/authoring/rust/src/lib.rs|\
                src/authoring/rust/src/bin/kexedit/file_edit.rs|src/authoring/rust/src/bin/kexedit/help.rs|\
                src/authoring/rust/src/bin/kexedit/inspect.rs|src/authoring/rust/src/bin/kexedit/main.rs|\
                src/authoring/rust/src/bin/kexedit/offset.rs)
                    macos=native-macos; windows=native-windows ;;
                scripts/build-native-cli.sh|scripts/kexedit-native.sh|tests/native-launcher.sh|\
                src/authoring/rust/src/bin/kexedit/directory.rs|src/authoring/rust/src/bin/kexedit/live.rs|\
                src/authoring/rust/tests/live_socket.rs)
                    macos=native-macos ;;
                src/authoring/rust/tests/windows_file.rs) windows=native-windows ;;
            esac
        fi
        # These generator inputs also keep their usual routes below.
        case "$path" in
            src/trajectory/fixtures.fixture.ts|src/authoring/first-drop.kex) release_benchmark=release-benchmark ;;
        esac
        # Inputs of the binding oracle and the world/transport publication check.
        case "$path" in
            src/authoring/rust/src/bin/kexedit/*) ;;
            src/authoring/rust/src/*|src/authoring/rust/Cargo.*|src/authoring/legacy_keys.rs|\
            src/authoring/legacy_regions.rs|src/trajectory/kernel/*.rs|src/trajectory/kernel/Cargo.*|\
            src/authoring/view-*.ts|oracle/rust-core/view-wasm.check.ts|scripts/build-view-wasm.sh|scripts/view-rustc.sh|\
            oracle/rust-core/saved-ride-release-reference.jsonl|oracle/rust-core/v[56]-motion-reference.jsonl|\
            oracle/rust-core/v1-v4-motion-reference.jsonl|src/authoring/first-drop.kex|src/authoring/geometric-handoff.kex|\
            src/authoring/body-rates.ts|src/authoring/constant-span.ts|src/authoring/document.ts|src/authoring/forces.ts|\
            src/authoring/geometry.ts|src/authoring/json-members.ts|src/authoring/prescriptions.ts|\
            src/authoring/shape-definitions.ts|src/authoring/shaped-transitions.ts|\
            src/trajectory/execution.ts|src/trajectory/integrator.ts|src/trajectory/kernel.wasm.ts|src/trajectory/norm.ts|\
            src/trajectory/observation.fixture.ts|src/trajectory/observe.ts|src/trajectory/policies.ts|\
            src/trajectory/resample.ts|src/trajectory/ride.ts|src/trajectory/trajectory.ts|src/trajectory/transport.ts|\
            src/path/path.ts|src/path/placement.ts|src/path/segments.ts|src/path/view.ts|\
            src/timeline/lanes.ts|src/timeline/observations.ts|src/playback.ts|src/presentation.ts|src/ride.ts|\
            src/rider-view.ts|src/transport.ts|src/view-scene.check.ts|src/world.ts|tests/preload.ts) view_wasm=view-wasm ;;
        esac
        # Capture shares edit state and staging; the viewer shares Get serialization.
        case "$path" in
            scripts/build-native-cli.sh|scripts/kexedit-native.sh|scripts/native-inspection.ts|tests/native-host-view.ts|\
            src/authoring/presentation-companion.ts|src/authoring/capture.ts|src/authoring/host-view*.ts|\
            src/authoring/rust/src/bin/kexedit/main.rs|src/authoring/rust/src/bin/kexedit/live.rs|\
            src/authoring/rust/src/bin/kexedit/capture.rs|src/authoring/rust/src/bin/kexedit/viewer.rs|\
            src/authoring/rust/src/bin/kexedit/presentation.rs|src/authoring/rust/src/bin/kexedit/offset.rs|\
            src/authoring/rust/src/bin/kexedit/directory.rs|src/authoring/rust/src/bin/kexedit/file_edit.rs|\
            src/authoring/rust/src/bin/kexedit/inspect.rs)
                native_presentation=native-presentation ;;
        esac
        # The native CLI links authoring and the motion kernel, not the view ABI.
        case "$path" in
            src/authoring/rust/src/bin/kexedit_view.rs) ;;
            src/authoring/rust/src/*|src/authoring/rust/Cargo.*|src/authoring/legacy_keys.rs|\
            src/authoring/legacy_regions.rs|src/trajectory/kernel/*.rs|src/trajectory/kernel/Cargo.*|\
            src/authoring/first-drop.kex|src/authoring/shape-definitions.ts) native_cli=native-cli ;;
        esac
        case "$path" in
            src/authoring/rust/src/bin/*) ;;
            src/authoring/rust/src/*|src/authoring/rust/Cargo.*|src/authoring/legacy_keys.rs|\
            src/authoring/legacy_regions.rs|src/trajectory/kernel/*.rs|src/trajectory/kernel/Cargo.*|\
            src/authoring/first-drop.kex|src/authoring/stalled.kex|\
            blender/extension/*|blender/build.sh|blender/native.py|blender/check.py|blender/check-native.py|\
            scripts/package-release.sh) blender_package=blender-package ;;
        esac
        case "$path" in
            blender/README.md|blender/check-viewport.py|blender/export.ts|blender/extension/*|blender/build.sh|\
            blender/native.py|blender/check.py|blender/check-native.py|scripts/package-release.sh) ;;
            src/authoring/rust/src/bin/kexedit/*|src/authoring/rust/tests/live_socket.rs|\
            docs/cli-contract.md|tests/cli-contract.ts|tests/cli-contract-results.json|\
            tests/native-launcher.sh) native_cli=native-cli ;;
            scripts/build-native-cli.sh|scripts/kexedit-native.sh|scripts/native-inspection.ts)
                native_cli=native-cli; application=application; browser=browser ;;
            tests/native-host-view.ts|src/authoring/presentation-companion.ts|\
            src/authoring/rust/tests/windows_file.rs|scripts/test-named.sh) ;;
            checks-plan.sh|tests/check-selection.sh) ;; # contracts are scheduled by checks.sh
            README.md|docs/*.md|CONTRIBUTING.md|AGENTS.md|benchmarks/rust-core/README.md|\
            oracle/rust-core/*.md|tests/driven-policy/README.md|tests/resolved-march/README.md) ;;
            benchmarks/rust-core/reference.ts) benchmark=benchmark ;;
            benchmarks/rust-core/workloads.ts) benchmark=benchmark; release_benchmark=release-benchmark ;;
            benchmarks/rust-core/check-release.sh|benchmarks/rust-core/generate.ts|benchmarks/rust-core/release.ts|\
            benchmarks/rust-core/release/.gitignore|benchmarks/rust-core/release/Cargo.*|\
            benchmarks/rust-core/release/src/*) release_benchmark=release-benchmark ;;
            benchmarks/*) ;; # benchmark data and manual tools do not qualify production code
            oracle/rust-core/view-wasm.check.ts|src/view-scene.check.ts) ;;
            src/authoring/view-*.ts|scripts/build-view-wasm.sh|scripts/view-rustc.sh) application=application; gpu=gpu; browser=browser ;;
            src/testing/reference-scene.ts) application=application; gpu=gpu ;;
            src/authoring/*.gpu.test.ts) application=application; gpu=gpu ;;
            tests/preload.ts) kernel=kernel; authoring=authoring-rust; application=application; gpu=gpu ;;
            src/authoring/preload.ts) printf '%s\n' "$all"; return ;;
            src/authoring/rust/*|oracle/rust-core/capture-v[56]-motion.ts|oracle/rust-core/saved-ride.check.ts|\
            oracle/rust-core/capture-legacy-ride.ts|oracle/rust-core/v1-v4-motion-reference.jsonl|\
            oracle/rust-core/v[56]-motion-reference.jsonl|oracle/rust-core/legacy-key-*.tsv) authoring=authoring-rust ;;
            src/authoring/legacy_keys.rs|src/authoring/legacy_regions.rs)
                kernel=kernel; authoring=authoring-rust; focus=focus ;;
            # Rust, not its TS consumers: kernel verifies the release bytes are unchanged.
            src/trajectory/kernel/*.rs|src/trajectory/kernel/Cargo.toml|src/trajectory/kernel/Cargo.lock) kernel=kernel ;;
            src/trajectory/kernel/build.ts|src/trajectory/kernel/nightly|src/authoring/*.rs|\
            tests/driven-policy/*|tests/resolved-march/*|oracle/rust-core/execution*|\
            oracle/rust-core/check-execution-*|oracle/rust-core/*spatial-*) kernel=kernel; focus=focus ;;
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
            tests/native-cli.ts) application=application; gpu=gpu; browser=browser ;;
            tests/headless-device.test.ts) application=application ;;
            tests/headless-device.ts) application=application; gpu=gpu; browser=browser ;;
            tests/capture-device-companion.ts) gpu=gpu ;;
            tests/check-host-browser.ts) ;; # Hosted browser entry point only
            tests/*.e2e.ts|tests/ride-fixture.ts|playwright.config.ts) browser=browser ;;
            src/authoring/first-drop.kex)
                benchmark=benchmark; application=application; gpu=gpu; browser=browser ;;
            src/authoring/*.ts)
                benchmark=benchmark; kernel=kernel; application=application; gpu=gpu; browser=browser ;;
            src/*.svelte|src/*.css|src/path/*.ts|src/timeline/*.ts|src/authoring/*.kex|\
            src/main.ts|src/page-subject.ts|src/ride.ts|src/world.ts|src/playback.ts|src/transport.ts|\
            src/presentation.ts|src/rider-view.ts|src/capability.ts|src/ride-selection.ts)
                application=application; gpu=gpu; browser=browser ;;
            *) printf '%s\n' "$all"; return ;;
        esac
    done
    printf '%s\n' "$benchmark $release_benchmark $kernel $authoring $native_cli $view_wasm ${application:-$focus} $native_presentation $gpu $browser $blender_package $macos $windows $mac_presentation $windows_presentation"
}
