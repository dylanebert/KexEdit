#!/usr/bin/env bash
set -euo pipefail

# Use a new directory so unrelated files cannot become release assets.
output=$1
mkdir -- "$output"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

sh blender/build.sh "$work/kexedit_path.zip"
unzip -q "$work/kexedit_path.zip" -d "$work/kexedit_path"
python3 blender/check.py "$work/kexedit_path"
mv -- "$work/kexedit_path.zip" "$output/"
(cd "$output" && sha256sum kexedit_path.zip > SHA256SUMS)
