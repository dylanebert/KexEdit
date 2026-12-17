"""Run first with Python, then with factory background Blender, passing the unpacked extension directory."""
import json
import subprocess
import sys
from fnmatch import fnmatchcase
from pathlib import Path
from tempfile import TemporaryDirectory

pkg = Path(sys.argv[-1]).resolve()
fixtures = Path(__file__).resolve().parents[1] / 'src/authoring'
ride = fixtures / 'first-drop.kex'
straight = fixtures / 'straight.ride.json'
before = ride.read_bytes()

if 'bpy' not in sys.modules:
    def solve(path):
        return json.loads(subprocess.check_output([pkg / 'kexedit-path', path]))

    native = solve(ride)
    assert native['endReason'] == 'complete' and native['endTick'] == 650
    assert native['lines'][str(0xebdbb2)][0] == [0, 0, 0]
    result = solve(straight)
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

    opener = bpy.ops.kexedit.open_path
    filters = opener.get_rna_type().properties['filter_glob'].default.split(';')
    for name, visible in [(ride.name, True), (straight.name, True), ('inverse.json', False)]:
        assert any(fnmatchcase(name, pattern) for pattern in filters) == visible, name
    assert addon.KEXEDIT_OT_open.filename_ext == '.kex'

    original = scene_snapshot()
    assert opener(filepath=str(ride)) == {'FINISHED'}
    native = addon.overlay
    assert native.name == ride.name and native.status == 'complete at tick 650'
    assert native.lines[0xebdbb2][0] == (0, 0, 0)
    with TemporaryDirectory() as directory:
        invalid = Path(directory) / 'invalid.kex'
        invalid.write_text('{"kex":2}')
        try:
            verdict = opener(filepath=str(invalid))
        except RuntimeError as error:
            assert 'unsupported file revision' in str(error)
        else:
            assert verdict == {'CANCELLED'}
        assert addon.overlay is native, 'A rejected open replaced the live overlay'
        assert invalid.read_text() == '{"kex":2}'
    assert scene_snapshot() == original, 'Opening the native overlay changed the scene'
    assert opener(filepath=str(straight)) == {'FINISHED'}
    lines = addon.overlay.lines
    assert lines[0xebdbb2][0] == (0, 0, 0) and lines[0xebdbb2][-1] == (0, 6, 0)
    assert lines[0xcc241d][1] == (.5, 0, 0) and lines[0x6b9d65][-1] == (0, 6, .5)
    assert scene_snapshot() == original, 'Opening the overlay changed the scene'
    assert bpy.ops.kexedit.clear_path() == {'FINISHED'} and addon.overlay is None
    assert scene_snapshot() == original, 'Clearing the overlay changed the scene'
    addon.unregister()

assert ride.read_bytes() == before
print('Native first drop and legacy straight ride OK')
