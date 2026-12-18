"""Run in isolated Blender with --enable-event-simulate and -- ARCHIVE CLI EVIDENCE_DIR."""
import faulthandler
import importlib
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
from time import monotonic
import traceback

import bpy
from bpy_extras.view3d_utils import location_3d_to_region_2d
from mathutils import Vector

if not __debug__:
    raise SystemExit('run the viewport checks without Python optimization')

faulthandler.enable()
bpy.context.preferences.view.show_splash = False
archive, cli, evidence = map(lambda p: Path(p).resolve(), sys.argv[-3:])
source = Path(__file__).resolve().parents[1] / 'src/authoring/first-drop.kex'
original = source.read_bytes()
ride = evidence / 'ride.kex'
ride.write_bytes(original)


def replace(data):
    temp = ride.with_suffix('.tmp')
    temp.write_bytes(data)
    temp.replace(ride)


def scenario():
    assert bpy.ops.extensions.package_install_files(filepath=str(archive), repo='user_default',
                                                    enable_on_install=True) == {'FINISHED'}
    addon = importlib.import_module('bl_ext.user_default.kexedit_path')
    assert Path(addon.__file__).is_relative_to(os.environ['BLENDER_USER_RESOURCES'])
    window = bpy.context.window_manager.windows[0]
    area = next(a for a in window.screen.areas if a.type == 'VIEW_3D')
    # A second viewport on the same screen must not be framed.
    other = next(a for a in window.screen.areas if a.type == 'OUTLINER')
    other.type = 'VIEW_3D'
    other_view = other.spaces.active.region_3d
    other_view.view_location = (41, 42, 43)
    other_state = tuple(other_view.view_location), other_view.view_distance
    space = area.spaces.active
    space.show_region_ui = True
    space.overlay.show_floor = False
    space.overlay.show_axis_x = space.overlay.show_axis_y = False
    region = next(r for r in area.regions if r.type == 'WINDOW')
    view = space.region_3d
    camera = bpy.data.objects['Camera']
    camera_state = camera.matrix_world.copy(), camera.data.lens
    state = {}

    def pose():
        return (tuple(view.view_location), view.view_distance, tuple(view.view_rotation), view.view_perspective)

    def live():
        return addon.overlay and addon.overlay.batches and addon.overlay.upload is None

    def capture(label):
        # Let the compositor receive the redraw before reading Blender's window pixels.
        area.tag_redraw()
        yield lambda: True
        with bpy.context.temp_override(window=window, area=area, region=region):
            assert bpy.ops.screen.screenshot(filepath=str(evidence / f'{label}.png')) == {'FINISHED'}
        state[label] = dict(view=pose(), overlays=space.overlay.show_overlays,
                            status=addon.watch_status, path=addon.overlay.status if addon.overlay else None,
                            batches=len(addon.overlay.batches) if addon.overlay else 0)
        (evidence / 'state.json').write_text(json.dumps(state, indent=2))

    yield lambda: True
    sidebar = next(r for r in area.regions if r.type == 'UI')
    sidebar.active_panel_category = 'KexEdit'
    unframed = pose()
    with bpy.context.temp_override(window=window, area=area, region=region):
        assert bpy.ops.kexedit.open_path('INVOKE_DEFAULT', filepath=str(ride)) == {'RUNNING_MODAL'}

    def browser():
        for w in bpy.context.window_manager.windows:
            for a in w.screen.areas:
                if a.type == 'FILE_BROWSER' and a.spaces.active.params:
                    return w, a

    yield browser
    picker, browser_area = browser()
    params = browser_area.spaces.active.params
    params.directory = os.fsencode(evidence) + b'/'
    params.filename = ride.name
    browser_region = next(r for r in browser_area.regions if r.type == 'WINDOW')
    picker.event_simulate(type='RET', value='PRESS', x=browser_region.x + browser_region.width // 2,
                          y=browser_region.y + browser_region.height // 2)
    yield live
    first = addon.overlay.lines
    assert pose() != unframed, 'File browser open did not fit its source viewport'
    assert (tuple(other_view.view_location), other_view.view_distance) == other_state
    projected = [location_3d_to_region_2d(region, view, Vector(point))
                 for points in first.values() for point in struct.iter_unpack('=3f', points)]
    assert all(p is not None and 0 < p.x < region.width and 0 < p.y < region.height for p in projected)
    yield from capture('01-open')
    state['01-open']['projected_bounds'] = [min(p.x for p in projected), min(p.y for p in projected),
                                             max(p.x for p in projected), max(p.y for p in projected)]
    state['01-open']['region_size'] = [region.width, region.height]

    view.view_location.x += .5
    view.view_distance *= 1.07
    user_pose = pose()
    initial = subprocess.check_output([cli, 'get', ride])
    yaw = json.loads(initial)['initialLanes']['yaw']['value']
    operation = json.dumps([dict(p=['initialLanes', 'yaw', 'value'], od=yaw, oi=yaw + .25)])
    inverse = evidence / 'inverse.json'
    with inverse.open('wb') as output:
        subprocess.run([cli, 'apply', ride, operation], stdout=output, check=True)
    changed = ride.read_bytes()
    yield lambda: live() and addon.overlay.lines != first
    assert pose() == user_pose and ride.read_bytes() == changed
    yield from capture('02-change')

    subprocess.run([cli, 'undo', ride, '--ops-file', inverse], stdout=subprocess.DEVNULL, check=True)
    assert subprocess.check_output([cli, 'get', ride]) == initial
    yield lambda: live() and addon.overlay.lines == first
    assert pose() == user_pose
    yield from capture('03-undo')

    replace(b'{"kex":2}')
    yield lambda: addon.watch_status.startswith('ride document kex:') and addon.overlay is None
    yield from capture('04-invalid')
    replace(original)
    yield lambda: live() and addon.overlay.lines == first
    assert pose() == user_pose
    yield from capture('05-recovered')

    space.overlay.show_overlays = False
    yield from capture('06-overlays-off')
    assert live(), 'Hiding overlays cleared the loaded path'
    space.overlay.show_overlays = True
    with bpy.context.temp_override(window=window, area=area, region=region):
        assert bpy.ops.kexedit.frame_path() == {'FINISHED'}
    assert pose() != user_pose
    yield from capture('07-manual-fit')
    with bpy.context.temp_override(window=window, area=area, region=region):
        assert bpy.ops.kexedit.clear_path() == {'FINISHED'}
        assert not bpy.ops.kexedit.frame_path.poll()
    assert addon.watch is None and not bpy.app.timers.is_registered(addon.poll_watch)
    assert (camera.matrix_world, camera.data.lens) == camera_state and ride.read_bytes() == original
    yield from capture('08-clear')

    def coverage():
        projected = [location_3d_to_region_2d(region, view, Vector(point))
                     for points in addon.overlay.lines.values() for point in struct.iter_unpack('=3f', points)]
        return sum(p is not None and 0 < p.x < region.width and 0 < p.y < region.height for p in projected), len(projected)

    cube = bpy.data.objects['Cube']
    cursor = bpy.context.scene.cursor
    far = (10000, 20000, 30000)
    cube.location = cursor.location = far
    for lock in ('object', 'cursor'):
        if lock == 'object':
            space.lock_object = cube
        else:
            space.lock_cursor = True
        yield lambda: True
        locked_pose = pose()
        clips = space.clip_start, space.clip_end
        with bpy.context.temp_override(window=window, area=area, region=region):
            assert bpy.ops.kexedit.open_path(filepath=str(ride)) == {'FINISHED'}
        yield live
        yield from capture(f'lock-{lock}')
        locked_coverage = coverage()
        with bpy.context.temp_override(window=window, area=area, region=region):
            result = bpy.ops.kexedit.frame_path()
        assert result == {'CANCELLED'}, f'{lock} Fit returned {result} with coverage {locked_coverage}'
        assert pose() == locked_pose and (space.clip_start, space.clip_end) == clips, f'{lock} view mutated'
        assert (space.lock_object == cube) if lock == 'object' else space.lock_cursor
        assert locked_coverage[0] == 0, locked_coverage
        space.lock_object = None
        space.lock_cursor = False
        with bpy.context.temp_override(window=window, area=area, region=region):
            assert bpy.ops.kexedit.frame_path() == {'FINISHED'}
        yield from capture(f'unlock-{lock}-fit')
        inside, total = coverage()
        assert inside == total, (lock, inside, total)
        state[f'lock-{lock}']['coverage'] = locked_coverage
        state[f'unlock-{lock}-fit']['coverage'] = [inside, total]

    # A large path should span multiple upload slices, yielding to other timers.
    large = json.loads(original)
    large.update(length=100_000, transitions=[])
    large['initialLanes']['pitch']['value'] = 1
    replace(json.dumps(large).encode())
    with bpy.context.temp_override(window=window, area=area, region=region):
        assert bpy.ops.kexedit.open_path(filepath=str(ride)) == {'FINISHED'}
    slices = set()
    samples = [monotonic()]

    def large_ready():
        samples.append(monotonic())
        if addon.overlay:
            slices.add(len(addon.overlay.batches))
        return live()

    yield large_ready
    assert addon.overlay.status == 'complete at tick 100000'
    assert any(0 < count < len(addon.overlay.batches) for count in slices), 'No intermediate upload observed'
    yield from capture('09-large')
    state['09-large']['observed_batch_counts'] = sorted(slices)
    state['09-large']['max_sample_gap_seconds'] = max(b - a for a, b in zip(samples, samples[1:]))
    (evidence / 'state.json').write_text(json.dumps(state, indent=2))
    with bpy.context.temp_override(window=window, area=area, region=region):
        assert bpy.ops.kexedit.clear_path() == {'FINISHED'}


steps = scenario()
ready = lambda: True
deadline = monotonic() + 20


def tick():
    global ready, deadline
    try:
        if ready():
            ready = next(steps)
            deadline = monotonic() + 20
        assert monotonic() < deadline, 'Viewport interaction timed out'
        return .02
    except StopIteration:
        (evidence / 'passed').touch()
    except Exception:
        (evidence / 'failure.txt').write_text(traceback.format_exc())
    bpy.ops.wm.quit_blender()
    return None


bpy.app.timers.register(tick, first_interval=.5)
