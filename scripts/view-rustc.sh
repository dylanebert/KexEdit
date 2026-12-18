#!/usr/bin/env bash
set -euo pipefail
# Cargo hashes local package paths into symbol names. Normalize the metadata for
# those packages only; leave Cargo's artifact filenames and registry IDs alone.
args=("$@")
case ${CARGO_PKG_NAME:-} in
    kexedit-authoring|kexedit-trajectory-kernel)
        for i in "${!args[@]}"; do
            if [[ ${args[i]} == metadata=* ]]; then args[i]="metadata=view-release-${CARGO_PKG_VERSION}"; fi
        done ;;
esac
exec "${args[@]}" "--remap-path-prefix=$KEXEDIT_VIEW_BUILD_ROOT=/kexedit" \
    "--remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}=/cargo" \
    "--remap-path-prefix=$KEXEDIT_VIEW_RUST_SOURCE=/rustc/$KEXEDIT_VIEW_RUST_COMMIT"
