#!/usr/bin/env bash
set -euo pipefail

runner=$(realpath "${1:-checks.sh}")
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
git init -q
git config user.name Checks
git config user.email checks@example.invalid
commit() {
    git add -A
    git -c commit.gpgsign=false commit -qm fixture
    git rev-parse HEAD
}
put() { mkdir -p "$(dirname "$1")"; printf '%s\n' "${2:-fixture}" > "$1"; }
expect() {
    local wanted=$1 actual
    shift
    actual=$(bash "$runner" plan "$@" | xargs)
    if [[ $actual != "$wanted" ]]; then
        printf 'Expected [%s], got [%s] for %s\n' "$wanted" "$actual" "$*" >&2
        exit 1
    fi
}

put docs/notes.md
put src/trajectory/kernel.wasm.ts
put src/authoring/rust/src/lib.rs
put oracle/rust-core/saved-ride.check.ts
base=$(commit)
full='selection benchmark release-benchmark kernel authoring-rust native-cli view-wasm application native-presentation gpu browser blender-package'
expect '' "$base" HEAD
put checks-plan.sh
selector=$(commit)
expect 'selection' "$base" "$selector"
# Exercise the documented entry point without running the selected tiers.
git branch fixture-base "$base"
git branch --set-upstream-to=fixture-base >/dev/null
put checks.sh 'if [[ $1 == plan ]]; then echo "$2"; else echo "${2:-full}"; fi'
expect_base() {
    local wanted=$1 actual
    shift
    actual=$(bash "${runner%/*}/pre-land.sh" "$@")
    if [[ $actual != "$wanted" ]]; then
        echo "pre-land.sh ${1:-upstream}: expected merge base $wanted, got $actual" >&2
        exit 1
    fi
}
expect_base "$base"
expect_base "$selector" HEAD
expect_base full --full
expect_base full missing
rm checks.sh
expect "$full"
expect "$full" missing HEAD
presentation_hosts='presentation-macos presentation-windows'
hosted_full="$full native-macos native-windows $presentation_hosts"
expect "$hosted_full" --hosted
expect "$hosted_full" --hosted missing HEAD
expect "$hosted_full" --hosted "$base" missing
put docs/notes.md changed
put README.md
put oracle/rust-core/README.md
docs=$(commit)
expect '' "$selector" "$docs"
expect '' --hosted "$selector" "$docs"
[[ $(bash "$runner" plan --hosted "$selector" "$docs" | bash "$runner" ci-outputs) == $'plan=|\nneeds-bun=false' ]]
for bad in $'native-cli\nunknown\n' $'native-cli\n\n' $'unknown\n' $'native-cli|native-windows\n' \
    $'native-cli native-cli\n' $'native-cli\r\n' ''; do
    if output=$(printf '%s' "$bad" | bash "$runner" ci-outputs 2> bad-plan); then
        printf 'Accepted malformed hosted plan: %q\n' "$bad" >&2
        exit 1
    fi
    [[ -z $output ]]
    grep -q 'Invalid hosted check' bad-plan
    rm bad-plan
done
put src/trajectory/kernel.wasm.ts changed
kernel=$(commit)
expect 'benchmark kernel view-wasm focus browser-smoke' "$docs" "$kernel"
put tests/editor.e2e.ts
interaction=$(commit)
expect 'browser' "$kernel" "$interaction"
expect "browser $presentation_hosts" --hosted "$kernel" "$interaction"
expect 'benchmark kernel view-wasm focus browser' "$docs" "$interaction"
put benchmarks/rust-core/reference.ts
benchmark=$(commit)
expect 'benchmark' "$interaction" "$benchmark"
put benchmarks/rust-core/baseline.jsonl
put benchmarks/rust-core/notes/results.json
assets=$(commit)
expect '' "$benchmark" "$assets"
put benchmarks/rust-core/check-release.sh 'echo release-workload-fixture'
put benchmarks/rust-core/release/src/main.rs
put benchmarks/rust-core/release/Cargo.toml
put benchmarks/rust-core/release.ts
put benchmarks/rust-core/generate.ts
release_bench=$(commit)
expect 'release-benchmark' "$assets" "$release_bench"
put benchmarks/rust-core/workloads.ts
shared_bench=$(commit)
expect 'benchmark release-benchmark' "$release_bench" "$shared_bench"
mkdir -p docs
git mv src/trajectory/kernel.wasm.ts $'docs/old\nk ernel.md'
rename=$(commit)
expect 'benchmark kernel view-wasm focus browser-smoke' "$shared_bench" "$rename"
git rm -q src/authoring/rust/src/lib.rs
deletion=$(commit)
expect 'authoring-rust native-cli view-wasm blender-package' "$rename" "$deletion"
put oracle/rust-core/capture-v6-motion.ts
put oracle/rust-core/v6-motion-reference.jsonl
sampled=$(commit)
expect 'authoring-rust view-wasm' "$deletion" "$sampled"
put oracle/rust-core/capture-legacy-ride.ts
put oracle/rust-core/v1-v4-motion-reference.jsonl
saved=$(commit)
expect 'authoring-rust view-wasm' "$sampled" "$saved"
put src/trajectory/kernel/execution.rs
native=$(commit)
expect 'kernel native-cli view-wasm blender-package' "$saved" "$native"
expect 'kernel native-cli view-wasm blender-package' --hosted "$saved" "$native"
put oracle/rust-core/execution-targets.check.ts
oracle_execution=$(commit)
expect 'kernel focus' "$native" "$oracle_execution"
expect 'kernel native-cli view-wasm focus blender-package' "$saved" "$oracle_execution"
put src/trajectory/observe.test.ts
test=$(commit)
expect 'focus' "$oracle_execution" "$test"
put oracle/rust-core/edit-targets.check.ts
oracle=$(commit)
expect 'kernel authoring-rust focus' "$test" "$oracle"
put tests/preload.ts
preload=$(commit)
expect 'kernel authoring-rust view-wasm application gpu' "$oracle" "$preload"
put src/authoring/first-drop.kex
fixture=$(commit)
expect 'benchmark release-benchmark native-cli view-wasm application gpu browser blender-package' "$preload" "$fixture"
expect "benchmark release-benchmark native-cli view-wasm application gpu browser blender-package native-macos native-windows $presentation_hosts" --hosted "$preload" "$fixture"
put src/trajectory/fixtures.fixture.ts
trajectory_fixture=$(commit)
expect 'benchmark release-benchmark kernel application gpu browser' "$fixture" "$trajectory_fixture"
put src/trajectory/observe.ts
observe=$(commit)
expect 'view-wasm application gpu browser' "$trajectory_fixture" "$observe"
put src/trajectory/train.ts
train=$(commit)
expect 'application' "$observe" "$train"
put src/path/path.ts
path=$(commit)
expect 'benchmark kernel view-wasm application gpu browser' "$train" "$path"
put src/trajectory/kernel.wasm.ts
mixed=$(commit)
expect 'benchmark kernel view-wasm application gpu browser' "$trajectory_fixture" "$mixed"
expect 'benchmark release-benchmark kernel view-wasm application gpu browser' "$fixture" "$mixed"
put .github/workflows/other.yml
unknown=$(commit)
expect "$full" "$mixed" "$unknown"
expect "$hosted_full" --hosted "$mixed" "$unknown"
put tests/check-selection.sh
selector_test=$(commit)
expect 'selection' "$unknown" "$selector_test"
put src/trajectory/kernel/lib.rs
selector_kernel=$(commit)
expect 'selection kernel native-cli view-wasm blender-package' "$unknown" "$selector_kernel"

# The selector can forget to schedule its own contracts; the runner must not.
mkdir "$tmp/mutant"
cp "$runner" "$tmp/mutant/checks.sh"
tee "$tmp/mutant/checks-plan.sh" >/dev/null <<'EOF'
select_checks() {
    local path
    while IFS= read -r -d '' path; do
        if [[ $path == src/trajectory/kernel/lib.rs ]]; then echo kernel; fi
    done
}
EOF
(
    runner="$tmp/mutant/checks.sh"
    expect 'selection' "$base" "$selector"
    expect 'selection' "$unknown" "$selector_test"
    expect 'selection kernel' "$unknown" "$selector_kernel"
)
tee "$tmp/mutant/checks-plan.sh" >/dev/null <<'EOF'
select_checks() {
    echo native-cli
    return 1
}
EOF
(
    runner="$tmp/mutant/checks.sh"
    expect "$hosted_full" --hosted "$base" "$selector"
)
rm -r "$tmp/mutant"

put checks.sh
runner_change=$(commit)
expect "$full" "$selector_kernel" "$runner_change"
expect "$full" "$unknown" "$runner_change"
put src/authoring/legacy_regions.rs
legacy_regions=$(commit)
expect 'kernel authoring-rust native-cli view-wasm focus blender-package' "$runner_change" "$legacy_regions"
put src/trajectory/kernel/Cargo.toml
manifest=$(commit)
expect 'kernel native-cli view-wasm blender-package' "$legacy_regions" "$manifest"
expect 'kernel native-cli view-wasm blender-package native-macos native-windows' --hosted "$legacy_regions" "$manifest"
put src/trajectory/kernel/build.ts
build_driver=$(commit)
expect 'kernel focus' "$manifest" "$build_driver"
put src/trajectory/kernel/extra-input.bin
unknown_kernel=$(commit)
expect "$full" "$build_driver" "$unknown_kernel"

previous=$unknown_kernel
host_input() {
    put "$1" "$previous"
    local next
    next=$(commit)
    expect "$2" "$previous" "$next"
    expect "$2${2:+${3:+ }}$3" --hosted "$previous" "$next"
    previous=$next
}
for input in docs/cli-contract.md tests/cli-contract.ts tests/cli-contract-results.json \
    src/authoring/rust/src/bin/kexedit/help.rs; do
    host_input "$input" native-cli 'native-macos native-windows'
done
for input in tests/native-launcher.sh src/authoring/rust/tests/live_socket.rs; do
    host_input "$input" native-cli native-macos
done
host_input src/authoring/rust/src/bin/kexedit/live.rs 'native-cli native-presentation' 'native-macos presentation-macos'
host_input src/authoring/rust/src/bin/kexedit/directory.rs 'native-cli native-presentation' 'native-macos presentation-macos'
for module in file_edit main offset; do
    host_input "src/authoring/rust/src/bin/kexedit/$module.rs" 'native-cli native-presentation' 'native-macos native-windows presentation-macos'
done
host_input src/authoring/rust/src/bin/kexedit/inspect.rs 'native-cli native-presentation' 'native-macos native-windows'
host_input src/authoring/rust/tests/windows_file.rs '' native-windows
cli_only=$previous
host_input scripts/test-named.sh '' 'native-macos native-windows'
for module in edit save lane_document state json envelope saved_ride lib; do
    host_input "src/authoring/rust/src/$module.rs" 'authoring-rust native-cli view-wasm blender-package' 'native-macos native-windows'
done
[[ $(bash "$runner" plan --hosted "$previous^" "$previous" | bash "$runner" ci-outputs) == \
    $'plan=|authoring-rust|native-cli|view-wasm|blender-package|native-macos|native-windows|\nneeds-bun=true' ]]
put src/authoring/shape-definitions.ts
shape_definitions=$(commit)
expect 'benchmark kernel native-cli view-wasm application gpu browser' "$previous" "$shape_definitions"
expect 'benchmark kernel native-cli view-wasm application gpu browser native-macos native-windows' --hosted "$previous" "$shape_definitions"
previous=$shape_definitions
for input in src/authoring/straight.ride.json src/authoring/manual.ride.json; do
    put "$input"
    next=$(commit)
    expect "$full" "$previous" "$next"
    previous=$next
done

view_base=$previous
put src/authoring/rust/src/bin/kexedit_view.rs
view_rust=$(commit)
put src/authoring/view-wasm.ts
view_binding=$(commit)
expect 'view-wasm application gpu browser' "$view_rust" "$view_binding"
put oracle/rust-core/view-wasm.check.ts
view_oracle=$(commit)
expect 'view-wasm' "$view_binding" "$view_oracle"

previous=$view_oracle
view_input() {
    put "$1" changed
    local next
    next=$(commit)
    expect "$2" "$previous" "$next"
    previous=$next
}
view_input src/authoring/geometric-handoff.kex 'view-wasm application gpu browser'
view_scene_input=$previous
view_input src/trajectory/observation.fixture.ts 'benchmark kernel view-wasm application gpu browser'
view_input src/transport.ts 'view-wasm application gpu browser'
view_input src/authoring/document.ts 'benchmark kernel view-wasm application gpu browser'
view_input src/timeline/lanes.ts 'view-wasm application gpu browser'
view_input src/timeline/observations.ts 'view-wasm application gpu browser'
view_input src/trajectory/observe.ts 'view-wasm application gpu browser'
view_input oracle/rust-core/v1-v4-motion-reference.jsonl 'authoring-rust view-wasm'
view_input oracle/rust-core/v5-motion-reference.jsonl 'authoring-rust view-wasm'
view_input oracle/rust-core/v6-motion-reference.jsonl 'authoring-rust view-wasm'
view_input oracle/rust-core/saved-ride-release-reference.jsonl 'kernel authoring-rust view-wasm focus'
view_input scripts/build-view-wasm.sh 'view-wasm application gpu browser'
view_build_driver=$previous
view_input scripts/view-rustc.sh 'view-wasm application gpu browser'
view_build_wrapper=$previous
expect 'authoring-rust view-wasm' "$view_base" "$view_rust"

for input in blender/extension/__init__.py blender/extension/worker.py blender/native.py \
    blender/build.sh blender/check.py blender/check-native.py scripts/package-release.sh; do
    view_input "$input" 'blender-package'
done
view_input blender/check-viewport.py ''
for input in scripts/build-native-cli.sh scripts/kexedit-native.sh; do
    host_input "$input" 'native-cli application native-presentation browser' 'native-macos presentation-macos'
done
host_input scripts/native-inspection.ts 'native-cli application native-presentation browser' 'native-macos native-windows presentation-macos'
view_input tests/native-cli.ts 'application gpu browser'
# File edits own the committed capture input and the staging name for its output.
view_input src/authoring/rust/src/bin/kexedit/file_edit.rs 'native-cli native-presentation'
file_edit_presentation=$previous
for module in directory capture inspect live main offset presentation viewer; do
    view_input "src/authoring/rust/src/bin/kexedit/$module.rs" 'native-cli native-presentation'
done
view_input src/authoring/presentation-companion.ts 'native-presentation'
view_input tests/native-host-view.ts 'native-presentation'
presentation_only=$previous

# Shared editor and Unix-only capture/follow inputs route independently of the local plan.
host_input src/View.svelte 'application gpu browser' "$presentation_hosts"
host_input src/capability.ts 'application gpu browser' "$presentation_hosts"
host_input scripts/build-view-wasm.sh 'view-wasm application gpu browser' "$presentation_hosts"
host_input tests/ride-fixture.ts browser "$presentation_hosts"
host_input playwright.config.ts browser "$presentation_hosts"
host_input tests/headless-device.ts 'application gpu browser' "$presentation_hosts"
host_input tests/headless-device.test.ts application ''
host_input tests/check-host-browser.ts '' "$presentation_hosts"
host_input src/path/path.ts 'benchmark kernel view-wasm application gpu browser' "$presentation_hosts"
for path_module in placement segments view; do
    host_input "src/path/$path_module.ts" 'view-wasm application gpu browser' "$presentation_hosts"
done
for trajectory_module in trajectory transport; do
    host_input "src/trajectory/$trajectory_module.ts" 'benchmark kernel view-wasm application gpu browser' "$presentation_hosts"
done
host_input src/authoring/prescriptions.ts 'benchmark kernel view-wasm application gpu browser' "$presentation_hosts"
host_input src/authoring/rust/src/ffi.rs 'authoring-rust native-cli view-wasm blender-package' ''
host_input src/trajectory/integrator.ts 'benchmark kernel view-wasm application gpu browser' ''
host_input tests/host-view.e2e.ts browser presentation-macos
host_input src/authoring/capture.gpu.test.ts 'application gpu' presentation-macos
host_input tests/capture-device-companion.ts gpu presentation-macos
host_input scripts/view-rustc.sh 'view-wasm application gpu browser' presentation-macos
[[ $(printf '%s\n' presentation-windows | bash "$runner" ci-outputs) == \
    $'plan=|presentation-windows|\nneeds-bun=false' ]]
host_input tests/native-chrome.e2e.ts browser ''
host_input src/view.gpu.test.ts 'application gpu' ''

# Record commands instead of building. The release-target suites are not run by bun test discovery.
put scripts/package-release.sh 'echo blender-package-fixture'
[[ $(bash "$runner" run blender-package) == $'\n== blender-package ==\nblender-package-fixture' ]]
put tests/check-selection.sh 'echo selector-fixture'
[[ $(bash "$runner" run selection | tail -n 1) == selector-fixture ]]
commands=$(bash "$runner" run $(bash "$runner" plan "$assets" "$release_bench"))
[[ $commands == $'\n== release-benchmark ==\nrelease-workload-fixture' ]]
mkdir bin
printf '#!/usr/bin/env bash\ncase "$1" in -s) echo "$MODEL_OS" ;; -m) echo "$MODEL_ARCH" ;; *) exit 2 ;; esac\n' > bin/uname
chmod +x bin/uname
for host in 'Linux x86_64' 'Linux aarch64' 'Darwin arm64' 'Darwin x86_64'; do
    read -r os arch <<< "$host"
    model=(env PATH="$tmp/bin:$PATH" MODEL_OS="$os" MODEL_ARCH="$arch" bash "$runner")
    result=$("${model[@]}" run-local blender-package selection 2>&1)
    if [[ $host == 'Linux x86_64' ]]; then
        grep -Fxq blender-package-fixture <<< "$result"
        [[ $result != *Deferred* ]]
    else
        grep -Fxq 'Deferred blender-package: runs in Linux x64 hosted CI (test and release).' <<< "$result"
        [[ $result != *blender-package-fixture* ]]
    fi
    grep -Fxq selector-fixture <<< "$result"
    # Explicit requests and hosted CI use run, never the local filter.
    [[ $("${model[@]}" run blender-package) == $'\n== blender-package ==\nblender-package-fixture' ]]
done
put scripts/build-native-cli.sh 'cargo build --locked --manifest-path src/authoring/rust/Cargo.toml --target-dir src/authoring/rust/target --release --features cli --bin kexedit'
put tests/native-launcher.sh 'echo launcher-control'
for tool in bun cargo bunx; do
    printf '#!/usr/bin/env bash\nprintf "%%s %%s\\n" "${0##*/}" "$*"\n' > "bin/$tool"
    printf 'if [[ ${0##*/} == bunx && $1 == playwright ]]; then echo "browser prebuilt: ${KEXEDIT_BROWSER_PREBUILT:-}"; fi\n' >> "bin/$tool"
    chmod +x "bin/$tool"
done
plan=$(bash "$runner" plan "$docs" "$kernel")
commands=$(PATH="$tmp/bin:$PATH" bash "$runner" run $plan)
for required in \
    'bun src/trajectory/kernel/build.ts --check' \
    'cargo test --locked --manifest-path src/trajectory/kernel/Cargo.toml --features policy-test --lib --tests' \
    'bun test --timeout 10000 ./tests/resolved-march/targets.check.ts ./oracle/rust-core/execution-targets.check.ts' \
    'bun test --path-ignore-patterns **/*.gpu.test.ts src/trajectory src/path oracle/rust-core tests/driven-policy tests/resolved-march' \
    'bunx playwright test --workers=1 --grep @shipped-kernel'; do
    if ! grep -Fxq "$required" <<< "$commands"; then
        printf 'Shipped-kernel route omitted: %s\n' "$required" >&2
        exit 1
    fi
done
if grep -Eq 'native-cli|authoring/rust/Cargo|/edit-targets\.check\.ts|bun check|typecheck|== gpu ==' <<< "$commands"; then
    printf 'Shipped-kernel route ran an unrelated check:\n%s\n' "$commands" >&2
    exit 1
fi
for route in "$(bash "$runner" plan "$rename" "$deletion")" \
    "$(bash "$runner" plan "$deletion" "$saved")" \
    "$(bash "$runner" plan "$saved" "$native")" "$(bash "$runner" plan)"; do
    commands=$(PATH="$tmp/bin:$PATH" bash "$runner" run $route)
    count=$(awk '{ for (i = 1; i <= NF; i++) if ($i == "./oracle/rust-core/saved-ride.check.ts") n++ } END { print n+0 }' <<< "$commands")
    if [[ $count != 1 ]]; then
        printf 'Expected one shared saved-ride check for [%s], got %s\n' "$route" "$count" >&2
        exit 1
    fi
done
for route in "$(bash "$runner" plan "$unknown_kernel" "$cli_only")" "$(bash "$runner" plan)"; do
    commands=$(PATH="$tmp/bin:$PATH" bash "$runner" run $route)
    cargo_args='--locked --manifest-path src/authoring/rust/Cargo.toml'
    for required in \
        "cargo test $cargo_args --features cli --bin kexedit --test live_socket" \
        "cargo build $cargo_args --target-dir src/authoring/rust/target --release --features cli --bin kexedit" \
        'launcher-control' \
        "bun tests/cli-contract.ts native -- $tmp/scripts/kexedit-native.sh"; do
        if [[ $(grep -Fxc "$required" <<< "$commands") != 1 ]]; then
            printf 'Native CLI route [%s] must run once: %s\n' "$route" "$required" >&2
            exit 1
        fi
    done
done
for route in "$(bash "$runner" plan "$view_base" "$view_rust")" \
    "$(bash "$runner" plan "$view_rust" "$view_binding")" \
    "$(bash "$runner" plan "$view_oracle" "$view_scene_input")" \
    "$(bash "$runner" plan "$view_build_driver" "$view_build_wrapper")" "$(bash "$runner" plan)"; do
    commands=$(PATH="$tmp/bin:$PATH" bash "$runner" run $route)
    check='bun test ./oracle/rust-core/view-wasm.check.ts ./src/view-scene.check.ts'
    if [[ $(grep -Fxc "$check" <<< "$commands") != 1 ]]; then
        printf 'View WASM route [%s] must run once: %s\n' "$route" "$check" >&2
        exit 1
    fi
done
commands=$(PATH="$tmp/bin:$PATH" bash "$runner" run native-cli)
if grep -Eq 'build:view|native-host-view|playwright|\.gpu\.test' <<< "$commands"; then
    printf 'Ordinary native CLI route requires presentation:\n%s\n' "$commands" >&2
    exit 1
fi
for route in "$(bash "$runner" plan "$file_edit_presentation^" "$file_edit_presentation")" \
    "$(bash "$runner" plan "$presentation_only^" "$presentation_only")" "$(bash "$runner" plan)"; do
    commands=$(PATH="$tmp/bin:$PATH" bash "$runner" run $route)
    if [[ " $route " == *' gpu '* ]]; then
        capture='bun test .gpu.test.ts'
        browser='bunx playwright test --workers=1'
    else
        capture='bun test src/authoring/capture.gpu.test.ts'
        browser='bunx playwright test --workers=1 tests/host-view.e2e.ts'
    fi
    for required in 'bun run build:view' 'bunx --no-install vite build' \
        "bun tests/native-host-view.ts $tmp/src/authoring/rust/target/release/kexedit" "$capture" "$browser" \
        'browser prebuilt: 1'; do
        if [[ $(grep -Fxc "$required" <<< "$commands") != 1 ]]; then
            printf 'Native presentation route [%s] must run once: %s\n' "$route" "$required" >&2
            exit 1
        fi
    done
    [[ $(grep -c '^cargo build .*--bin kexedit$' <<< "$commands") == 1 ]]
    [[ $(grep -Fxc "$capture" <<< "$commands") == 1 ]]
    [[ $(grep -c '^bunx playwright test' <<< "$commands") == 1 ]]
done
printf 'Check selection passed\n'
