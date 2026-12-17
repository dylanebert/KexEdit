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
