# Inspect a KexEdit ride in Blender 5.3 (Linux x64)

In **Edit → Preferences → Add-ons**, choose **Install from Disk** from the top-right menu and select `kexedit_path.zip`. Enable **KexEdit Path** if needed. The zip includes the solver; Blender needs no Bun installation.

In the 3D Viewport, press **N**, open the **KexEdit** tab, then **Open KexEdit Ride**. Choose a saved `.kex` or legacy `.ride.json`. The first nonempty path fits the opening viewport unless it’s in camera view. Later saves preserve your view. Click **Fit Path** to recenter the path or leave camera view without editing the scene camera. Leave **Show Overlays** on. Each Blender unit represents one meter: +Y forward, +Z up. The cream line follows the heart; red ticks point right and green ticks point up in the train's frame.

The panel reports where the solve ended. A stalled or unsatisfiable ride shows only its solved prefix. Save changes to the same file to refresh the overlay. **Clear** stops following the file and removes the overlay from all viewports. No scene objects are created and the path isn't saved in the blend file.

## Build and check from the repository root

With Cargo, Python 3, `zip`, `unzip` and Blender 5.3 installed, run:

```sh
dir=$(mktemp -d)
sh blender/build.sh "$dir/kexedit_path.zip"
unzip -q "$dir/kexedit_path.zip" -d "$dir/kexedit_path"
python3 blender/check.py "$dir/kexedit_path"
BLENDER_USER_RESOURCES="$dir/user" blender -b --factory-startup --python-exit-code 1 -P blender/check.py -- "$dir/kexedit_path.zip"
```

These check file updates, the installed extension’s operators and worker shutdown, not drawing. For the viewport check, run `blender/check-viewport.py` in an isolated Blender session with `--enable-event-simulate` and pass the zip, the native `kexedit` binary and a fresh evidence directory after `--`. The check installs the extension, edits a temporary ride and captures the viewport through undo, recovery and clear.

## Native reader development (Linux x64)

To check the reader independently of Blender, run from the repository root:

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

`native.RideReader.read` solves synchronously, so call it in the worker, not on Blender’s UI thread. Its line pairs are already in Blender axes.
