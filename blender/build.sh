#!/bin/sh
set -eu
output=$(realpath -m "${1:-/tmp/kexedit_path.zip}")
cd "$(dirname "$0")"
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
bun build --compile --no-compile-autoload-bunfig --no-compile-autoload-dotenv --target=bun-linux-x64 export.ts --outfile "$stage/kexedit-path"
zip -j "$stage/kexedit_path.zip" extension/__init__.py extension/live.py extension/blender_manifest.toml "$stage/kexedit-path"
mv "$stage/kexedit_path.zip" "$output"
