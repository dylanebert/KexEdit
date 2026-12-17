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
base=$(commit)
full='benchmark rust application gpu browser'
expect "$full"
expect "$full" missing HEAD
expect '' "$base" HEAD
put docs/notes.md changed
docs=$(commit)
expect '' "$base" "$docs"
put src/trajectory/kernel.wasm.ts changed
kernel=$(commit)
expect 'rust application gpu browser-smoke' "$docs" "$kernel"
put tests/editor.e2e.ts
interaction=$(commit)
expect 'browser' "$kernel" "$interaction"
expect 'rust application gpu browser' "$docs" "$interaction"
put benchmarks/rust-core/reference.ts
benchmark=$(commit)
expect 'benchmark' "$interaction" "$benchmark"
mkdir -p docs
git mv src/trajectory/kernel.wasm.ts $'docs/old\nk ernel.md'
rename=$(commit)
expect 'rust application gpu browser-smoke' "$benchmark" "$rename"
git rm -q src/authoring/rust/src/lib.rs
deletion=$(commit)
expect 'rust application gpu browser-smoke' "$rename" "$deletion"
put oracle/rust-core/fixture.json
oracle=$(commit)
expect 'rust application' "$deletion" "$oracle"
put .github/workflows/other.yml
unknown=$(commit)
expect "$full" "$oracle" "$unknown"

# Record commands instead of building. The release-target suites are not run by bun test discovery.
mkdir bin
: > tests/check-selection.sh
for tool in bun cargo bunx; do
    printf '#!/usr/bin/env bash\nprintf "%%s %%s\\n" "${0##*/}" "$*"\n' > "bin/$tool"
    chmod +x "bin/$tool"
done
plan=$(bash "$runner" plan "$docs" "$kernel")
commands=$(PATH="$tmp/bin:$PATH" bash "$runner" run $plan)
for required in \
    'bun src/trajectory/kernel/build.ts --check' \
    'cargo test --locked --manifest-path src/authoring/rust/Cargo.toml' \
    'cargo test --locked --manifest-path src/trajectory/kernel/Cargo.toml --features policy-test --lib --tests' \
    'bun test --timeout 10000 ./tests/resolved-march/targets.check.ts ./oracle/rust-core/*.check.ts' \
    'bunx playwright test --workers=1 --grep @shipped-kernel'; do
    if ! grep -Fxq "$required" <<< "$commands"; then
        printf 'Shipped-kernel route omitted: %s\n' "$required" >&2
        exit 1
    fi
done
printf 'Check selection passed\n'
