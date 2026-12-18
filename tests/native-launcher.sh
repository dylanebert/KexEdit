#!/usr/bin/env bash
set -euo pipefail
root=$PWD
launcher=$root/scripts/kexedit-native.sh
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp src/authoring/first-drop.kex "$work/ride.kex"

# The project command must build before launching, even if an old binary exists.
# Use real launchers and a real binary; only Cargo is substituted here.
checkout=$work/checkout
mkdir -p "$checkout"/{scripts,bin,src/authoring/rust/target/release}
cp package.json "$checkout/"
cp scripts/{build-native-cli,kexedit-native}.sh "$checkout/scripts/"
cp "$work/ride.kex" "$checkout/ride.kex"
printf 'await Bun.write("reference-used", "");\n' > "$checkout/src/authoring/cli.ts"
(
    cd "$checkout"
    status=0
    scripts/kexedit-native.sh solve ride.kex > stdout 2> stderr || status=$?
    [[ $status == 1 && ! -s stdout && ! -e reference-used ]]
    grep -Fq 'Native CLI not built' stderr

    ln -s "$root/src/authoring/rust/target/release/kexedit" src/authoring/rust/target/release/kexedit
    printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> cargo-calls\nexit "${FAIL_BUILD:-0}"\n' > bin/cargo
    chmod +x bin/cargo
    export PATH="$PWD/bin:$PATH"
    bun run kexedit solve ride.kex > stdout 2> stderr
    grep -Fxq 'Verdict: complete' stdout
    # Bun itself can print the package script to stderr; the native process must not.
    if grep -v '^\$ ' stderr; then exit 1; fi
    [[ ! -e reference-used && $(wc -l < cargo-calls) -eq 1 ]]
    grep -Fxq 'build --locked --manifest-path src/authoring/rust/Cargo.toml --target-dir src/authoring/rust/target --release --features cli --bin kexedit --quiet' cargo-calls

    status=0
    FAIL_BUILD=47 bun run kexedit solve ride.kex > stdout 2> stderr || status=$?
    [[ $status == 47 && ! -s stdout && ! -e reference-used ]]
)
cd "$work"
# The caller can supply files, not executable code. No Bun is needed to solve.
mkdir -p src/authoring
printf '%s\n' '#!/bin/sh' 'touch ran-caller-bun' > bun
chmod +x bun
printf "throw Error('caller companion ran');\n" > src/authoring/presentation-companion.ts
if ! PATH=. "$launcher" solve ride.kex > solve; then
    echo 'Native project launcher needs Bun for an ordinary solve' >&2
    exit 1
fi
grep -Fxq 'Verdict: complete' solve
if PATH=. "$launcher" capture ride.kex --output ride.png > stdout 2> stderr; then
    echo 'Native project launcher accepted a caller-local Bun' >&2
    exit 1
fi
grep -q KEXEDIT_PRESENTATION_BUN stderr
[[ ! -s stdout && ! -e ride.png && ! -e ran-caller-bun ]]
