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
full='benchmark kernel authoring-rust application gpu browser'
expect "$full"
expect "$full" missing HEAD
expect '' "$base" HEAD
put docs/notes.md changed
put README.md
put oracle/rust-core/README.md
docs=$(commit)
expect '' "$base" "$docs"
put src/trajectory/kernel.wasm.ts changed
kernel=$(commit)
expect 'benchmark kernel focus browser-smoke' "$docs" "$kernel"
put tests/editor.e2e.ts
interaction=$(commit)
expect 'browser' "$kernel" "$interaction"
expect 'benchmark kernel focus browser' "$docs" "$interaction"
put benchmarks/rust-core/reference.ts
benchmark=$(commit)
expect 'benchmark' "$interaction" "$benchmark"
mkdir -p docs
git mv src/trajectory/kernel.wasm.ts $'docs/old\nk ernel.md'
rename=$(commit)
expect 'benchmark kernel focus browser-smoke' "$benchmark" "$rename"
git rm -q src/authoring/rust/src/lib.rs
deletion=$(commit)
expect 'authoring-rust' "$rename" "$deletion"
put oracle/rust-core/capture-v6-motion.ts
put oracle/rust-core/v6-motion-reference.jsonl
sampled=$(commit)
expect 'authoring-rust' "$deletion" "$sampled"
put oracle/rust-core/capture-legacy-ride.ts
put oracle/rust-core/v1-v4-motion-reference.jsonl
saved=$(commit)
expect 'authoring-rust' "$sampled" "$saved"
put src/trajectory/kernel/execution.rs
put oracle/rust-core/execution-targets.check.ts
native=$(commit)
expect 'kernel focus' "$saved" "$native"
put src/trajectory/observe.test.ts
test=$(commit)
expect 'focus' "$native" "$test"
put oracle/rust-core/edit-targets.check.ts
oracle=$(commit)
expect 'kernel authoring-rust focus' "$test" "$oracle"
put tests/preload.ts
preload=$(commit)
expect 'kernel authoring-rust application gpu' "$oracle" "$preload"
put src/authoring/first-drop.kex
fixture=$(commit)
expect 'benchmark application gpu browser' "$preload" "$fixture"
put src/trajectory/observe.ts
observe=$(commit)
expect 'application gpu browser' "$fixture" "$observe"
put src/trajectory/train.ts
train=$(commit)
expect 'application' "$observe" "$train"
put src/path/path.ts
path=$(commit)
expect 'benchmark kernel application gpu browser' "$train" "$path"
put src/trajectory/kernel.wasm.ts
mixed=$(commit)
expect 'benchmark kernel application gpu browser' "$fixture" "$mixed"
put .github/workflows/other.yml
unknown=$(commit)
expect "$full" "$mixed" "$unknown"

# Record commands instead of building. The release-target suites are not run by bun test discovery.
put tests/check-selection.sh ':'
mkdir bin
for tool in bun cargo bunx; do
    printf '#!/usr/bin/env bash\nprintf "%%s %%s\\n" "${0##*/}" "$*"\n' > "bin/$tool"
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
if grep -Eq 'authoring/rust/Cargo|/edit-targets\.check\.ts|bun check|typecheck|== gpu ==' <<< "$commands"; then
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
printf 'Check selection passed\n'
