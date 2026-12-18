# Inspect a KexEdit ride in Blender 5.3 (Linux x64)

In **Edit → Preferences → Add-ons**, choose **Install from Disk** from the top-right menu and select `kexedit_path.zip`. Enable **KexEdit Path** if needed. The zip includes the solver; Blender needs no Bun installation.

In the 3D Viewport, press **N**, open the **KexEdit** tab, then **Open KexEdit Ride**. Choose a saved `.kex` and click **Fit Path**. The picker also shows legacy `.ride.json` rides. This centers the path and expands the viewport clipping range if needed without editing the scene camera. Leave **Show Overlays** on. Each Blender unit represents one meter: +Y forward, +Z up. The cream line follows the heart; red ticks point right and green ticks point up in the train's frame.

The panel reports where the solve ended. A stalled or unsatisfiable ride shows only its solved prefix. Open the file again to refresh the snapshot. **Clear** removes it from all viewports. No scene objects are created and the path isn't saved in the blend file.

## Build and check from the repository root

With dependencies installed, run:

```sh
dir=$(mktemp -d)
sh blender/build.sh "$dir/kexedit_path.zip"
unzip -q "$dir/kexedit_path.zip" -d "$dir/kexedit_path"
python blender/check.py "$dir/kexedit_path"
BLENDER_USER_RESOURCES="$dir/user" blender -b --factory-startup --python-exit-code 1 -P blender/check.py -- "$dir/kexedit_path"
```

These check the compiled export, the picker's registered filters and Blender operators, not drawing. To check the viewport, install the zip, pick `src/authoring/first-drop.kex`, fit the drop, toggle overlays, then clear it.

## Native reader development (Linux x64)

The native reader is not yet in the extension zip. From the repository root, run the focused checks first, then build and exercise the shared library in plain Python:

```sh
dir=$(mktemp -d)
manifest=src/authoring/rust/Cargo.toml
cargo test --locked --manifest-path "$manifest" --target-dir "$dir" --features ffi --lib ffi::tests
python3 -B blender/check-native.py
cargo rustc --locked --release --manifest-path "$manifest" --target-dir "$dir" --features ffi --lib --crate-type cdylib
python3 -B blender/check-native.py "$dir/release/libkexedit_authoring.so"
# Negative control: must fail the straight chord's first endpoint assertion.
python3 -B blender/check-native.py --wrong-axis "$dir/release/libkexedit_authoring.so"
```

A worker can load `native.RideReader(library_path)` once and call `reader.read(saved_bytes)` for each snapshot. It returns `endReason`, `endTick`, `refusal`, `path`, and `lines`. The line pairs are already in Blender axes, keyed by integer RGB; do not apply the old export's axis conversion again. A physical refusal returns the solved prefix (empty if no tick was accepted); invalid input or failed publication raises `native.RideError`. All returned data is Python-owned. The reader neither opens nor watches the ride file, and the solve is synchronous.
