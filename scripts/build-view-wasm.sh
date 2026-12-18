#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
root=src/authoring/rust
build=(cargo build --locked --release --manifest-path "$root/Cargo.toml" --target-dir "$root/target"
    --target wasm32-unknown-unknown --no-default-features --features view --bin kexedit_view)
if [[ ${OS:-} == Windows_NT ]]; then
    # Windows Cargo cannot start the Bash wrapper. The native build only needs
    # the viewer ABI, not byte identity with the reproducible Unix release.
    CARGO_ENCODED_RUSTFLAGS='-Cstrip=symbols' "${build[@]}"
    exit
fi
wrapper=./scripts/view-rustc.sh
# Include the wrapper contents in Cargo's fingerprint, not its checkout path.
read -r fingerprint _ < <(cksum < "$wrapper")
# The launcher path may survive a toolchain upgrade. Query it here and let
# Cargo refresh its compiler fingerprint for both host and WASM dependencies.
compiler=${RUSTC:-rustc}
commit=$("$compiler" -vV | awk '/^commit-hash: / { print $2 }')
[[ $commit =~ ^[0-9a-f]{40}$ ]]
sysroot=$("$compiler" --print sysroot)
KEXEDIT_VIEW_BUILD_ROOT=$(pwd -P) KEXEDIT_VIEW_RUST_SOURCE="$sysroot/lib/rustlib/src/rust" \
    KEXEDIT_VIEW_RUST_COMMIT="$commit" RUSTC_WRAPPER="$wrapper" CARGO_CACHE_RUSTC_INFO=0 \
    CARGO_ENCODED_RUSTFLAGS=$(printf '%s\x1f%s' '-Cstrip=symbols' "--cfg=kexedit_view_wrapper_$fingerprint") \
    "${build[@]}"
