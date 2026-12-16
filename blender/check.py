"""Run first with Python, then with factory background Blender, passing the unpacked extension directory."""
import json
import subprocess
import sys
from pathlib import Path

pkg = Path(sys.argv[-1]).resolve()
ride = Path(__file__).resolve().parents[1] / 'src/authoring/straight.ride.json'
before = ride.read_bytes()

if 'bpy' not in sys.modules:
    result = json.loads(subprocess.check_output([pkg / 'kexedit-path', ride]))
    assert result['endReason'] == 'complete' and result['endTick'] == 100
    lines = result['lines']
    assert lines[str(0xebdbb2)] == [[0, 0, -i / 2] for i in range(12) for i in (i, i + 1)]
    assert lines[str(0xcc241d)][:2] == [[0, 0, 0], [.5, 0, 0]]
    assert lines[str(0x6b9d65)][-2:] == [[0, 0, -6], [0, .5, -6]]
else:
    import bpy
    import importlib
    sys.path.insert(0, str(pkg.parent))
    addon = importlib.import_module(pkg.name)
    addon.register()
    def scene_snapshot():
        cube = bpy.data.objects['Cube']
        return (list(bpy.data.objects), list(bpy.data.meshes), cube.matrix_world.copy(),
                [v.co.copy() for v in cube.data.vertices])

    original = scene_snapshot()
    assert bpy.ops.kexedit.open_path(filepath=str(ride)) == {'FINISHED'}
    lines = addon.overlay.lines
    assert lines[0xebdbb2][0] == (0, 0, 0) and lines[0xebdbb2][-1] == (0, 6, 0)
    assert lines[0xcc241d][1] == (.5, 0, 0) and lines[0x6b9d65][-1] == (0, 6, .5)
    assert scene_snapshot() == original, 'Opening the overlay changed the scene'
    assert bpy.ops.kexedit.clear_path() == {'FINISHED'} and addon.overlay is None
    assert scene_snapshot() == original, 'Clearing the overlay changed the scene'
    addon.unregister()

assert ride.read_bytes() == before
print('Straight ride OK')
