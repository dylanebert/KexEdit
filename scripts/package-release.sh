#!/usr/bin/env bash
set -euo pipefail

# Use a new directory so unrelated files cannot become release assets.
output=$1
mkdir -- "$output"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

sh blender/build.sh "$work/kexedit_path.zip"
diff -u <(printf '%s\n' __init__.py blender_manifest.toml libkexedit_authoring.so live.py native.py worker.py | LC_ALL=C sort) \
    <(unzip -Z1 "$work/kexedit_path.zip" | LC_ALL=C sort)
unzip -q "$work/kexedit_path.zip" -d "$work/kexedit_path"
python3 -B - "$work/kexedit_path/blender_manifest.toml" <<'PY'
import sys

try:
    import tomllib
except ImportError:
    sys.exit('Blender package checks require Python 3.11 or newer (tomllib)')

try:
    with open(sys.argv[1], 'rb') as file:
        manifest = tomllib.load(file)
except (OSError, ValueError) as error:
    sys.exit(f'Invalid blender_manifest.toml: {error}')

for key, expected in {'id': 'kexedit_path', 'type': 'add-on', 'blender_version_min': '5.3.0',
                      'platforms': ['linux-x64']}.items():
    if manifest.get(key) != expected:
        sys.exit(f'Invalid blender_manifest.toml: {key} must be {expected!r}')
PY
python3 -B blender/check-native.py
python3 -B blender/check.py "$work/kexedit_path"
mv -- "$work/kexedit_path.zip" "$output/"
(cd "$output" && sha256sum kexedit_path.zip > SHA256SUMS && sha256sum -c SHA256SUMS)
