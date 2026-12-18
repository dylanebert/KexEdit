"""Check an unpacked extension with Python, then install its ZIP in background Blender."""
import fcntl
import json
import os
import struct
import sys
import termios
from array import array
from contextlib import contextmanager
from fnmatch import fnmatchcase
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic, sleep

fixtures = Path(__file__).resolve().parents[1] / 'src/authoring'
ride = fixtures / 'first-drop.kex'
straight = fixtures / 'straight.ride.json'
before = ride.read_bytes()
straight_bytes = straight.read_bytes()
CHORD, RIGHT, UP = 0xebdbb2, 0xcc241d, 0x6b9d65
BAD_REVISION = 'ride document kex: unsupported file revision; expected 1'


def wait_for(test, message):
    deadline = monotonic() + 5
    while monotonic() < deadline:
        if test():
            return
        sleep(.01)
    raise AssertionError(message)


def replace(path, data):
    temp = path.with_suffix('.tmp')
    temp.write_bytes(data)
    temp.replace(path)


@contextmanager
def saved_ride(data=before):
    with TemporaryDirectory() as directory:
        path = Path(directory) / 'ride.kex'
        path.write_bytes(data)
        yield path


def assert_reaped(proc):
    assert not Path(f'/proc/{proc.pid}').exists(), 'Worker survived teardown or was not reaped'
    assert proc.stdout.closed, 'Result pipe survived teardown'


def points(lines, color):
    return list(struct.iter_unpack('=3f', lines[color]))


def straight_geometry(lines):
    assert points(lines, CHORD) == [(0, i / 2, 0) for i in range(12) for i in (i, i + 1)]
    assert points(lines, RIGHT)[:2] == [(0, 0, 0), (.5, 0, 0)]
    assert points(lines, UP)[-2:] == [(0, 6, 0), (0, 6, .5)]


def gated_command(worker, gate, mode):
    # Gate before the actual packaged solve, or simulate a solve that never returns.
    code = '''import os, sys, time
from pathlib import Path
gate, mode, worker, *args = sys.argv[1:]
Path(gate).touch()
if mode == 'busy':
    while True: pass
while not Path(gate + '.release').exists(): time.sleep(.005)
os.execv(sys.executable, [sys.executable, '-E', '-S', '-B', worker, *args])
'''
    return sys.executable, '-E', '-S', '-B', '-c', code, gate, mode, worker


def arrives(watch, status, verdict=None):
    def consume():
        update = watch.poll()
        if update is None:
            return False
        actual, geometry = update
        if actual == 'Live':
            assert status == 'Live' and geometry[1] == verdict, ('Obsolete publication', geometry[1], verdict)
        if actual == status:
            assert (geometry is not None) == (status == 'Live'), update
            answer.append(geometry)
            return True
        return False

    answer = []
    wait_for(consume, f'Watch did not reach {status}: {verdict}')
    return answer[0]


def unread_bytes(proc):
    unread = array('i', [0])
    fcntl.ioctl(proc.stdout.fileno(), termios.FIONREAD, unread, True)
    return unread[0]


def peak_rss(pid):
    return next(line.split(':')[1].strip() for line in Path(f'/proc/{pid}/status').read_text().splitlines()
                if line.startswith('VmHWM:'))


def plain(pkg):
    sys.path.insert(0, str(pkg))
    from live import Watch, WORKER

    @contextmanager
    def following(path, command=None):
        watch = Watch(path, command)
        try:
            yield watch
        finally:
            watch.close()

    with saved_ride() as path, following(path) as watch:
        _, _, lines = arrives(watch, 'Live', 'complete at tick 650')
        assert points(lines, CHORD)[0] == (0, 0, 0)
        edited = json.loads(before)
        edited['initialLanes']['yaw']['value'] = .25
        replace(path, json.dumps(edited).encode())
        changed = arrives(watch, 'Live', 'complete at tick 650')[2]
        assert changed[CHORD] != lines[CHORD], 'Changing authored yaw did not change the path'
        replace(path, before)
        assert arrives(watch, 'Live', 'complete at tick 650')[2] == lines
        replace(path, straight_bytes)
        straight_geometry(arrives(watch, 'Live', 'complete at tick 100')[2])
        # Truncate the same inode, leave it partial long enough to get a refusal,
        # then finish it without rename. Also exercise a different invalid document.
        with path.open('wb') as file:
            file.write(before[:10])
            file.flush()
            assert watch.poll() == ('Updating', None)
            def partial():
                update = watch.poll()
                if update:
                    assert update[1] is None and update[0] != 'Live', update
                    return True
                return False
            wait_for(partial, 'Partial write did not produce a diagnostic')
            file.write(before[10:])
        arrives(watch, 'Live', 'complete at tick 650')
        path.write_text('{"kex":2}')
        arrives(watch, BAD_REVISION)
        path.unlink()
        arrives(watch, 'File missing')
        replace(path, straight_bytes)
        straight_geometry(arrives(watch, 'Live', 'complete at tick 100')[2])
        for _ in range(5):
            assert watch.poll() is None and watch.process is None, 'Unchanged file was solved again'
        assert path.read_bytes() == straight_bytes

    for supersede in ('replace', 'drop'):
        with saved_ride() as path:
            gate = path.with_suffix('.gate')
            with following(path, gated_command(WORKER, gate, 'gate')) as watch:
                arrives(watch, 'Updating')
                retired = watch.process
                wait_for(gate.exists, 'Worker did not reach the solve gate')
                if supersede == 'replace':
                    replace(path, straight_bytes)
                else:
                    path.unlink()
                arrives(watch, 'Updating' if supersede == 'replace' else 'File missing')
                assert_reaped(retired)
                if supersede == 'replace':
                    gate.with_suffix('.gate.release').touch()
                    arrives(watch, 'Live', 'complete at tick 100')

    with saved_ride() as original:
        alias = original.with_name('selected.kex')
        other = original.with_name('other.kex')
        other.write_bytes(straight_bytes)
        alias.symlink_to(original)
        gate = original.with_suffix('.gate')
        with following(alias, gated_command(WORKER, gate, 'gate')) as watch:
            arrives(watch, 'Updating')
            retired = watch.process
            wait_for(gate.exists, 'Worker did not reach the open gate')
            alias.unlink()
            alias.symlink_to(other)
            gate.with_suffix('.gate.release').touch()
            wait_for(lambda: retired.poll() is not None, 'Worker did not finish the raced open')
            alias.unlink()
            alias.symlink_to(original)
            # The parent sees the same revision before and after; only the open
            # descriptor can reveal that the worker read a transient replacement.
            arrives(watch, 'Live', 'complete at tick 650')
            assert_reaped(retired)

    long_ride = json.loads(before)
    long_ride.update(length=100_000, transitions=[])
    long_ride['initialLanes']['pitch']['value'] = 1
    large = json.dumps(long_ride).encode()
    for supersede in ('replace', 'drop', 'mid-transfer', 'after transfer', 'none'):
        with saved_ride(large) as path, following(path) as watch:
            arrives(watch, 'Updating')
            retired = watch.process
            capacity = fcntl.fcntl(retired.stdout.fileno(), fcntl.F_GETPIPE_SZ)
            wait_for(lambda: unread_bytes(retired) == capacity, '100,000-tick result did not fill the pipe')
            if supersede == 'replace':
                replace(path, straight_bytes)
                arrives(watch, 'Live', 'complete at tick 100')
            elif supersede == 'drop':
                path.unlink()
                arrives(watch, 'File missing')
            elif supersede == 'mid-transfer':
                assert watch.poll() is None and watch.pending, 'Partial transfer was not staged'
                replace(path, straight_bytes)
                arrives(watch, 'Live', 'complete at tick 100')
            elif supersede == 'after transfer':
                receive = watch._receive
                def receive_then_replace():
                    candidate = receive()
                    if candidate is not None:
                        assert candidate[0] == 'Live' and candidate[1][1] == 'complete at tick 100000'
                        watch._receive = receive
                        replace(path, straight_bytes)
                    return candidate
                watch._receive = receive_then_replace
                arrives(watch, 'Live', 'complete at tick 100')
            else:
                worker_rss = peak_rss(retired.pid)
                parent_rss = peak_rss(os.getpid())
                start = monotonic()
                _, _, lines = arrives(watch, 'Live', 'complete at tick 100000')
                size = sum(map(len, lines.values()))
                assert size > capacity and set(lines) == {CHORD, RIGHT, UP}
                print(f'Large result: {size:,} bytes over {capacity:,}-byte pipe in {monotonic()-start:.2f}s; '
                      f'worker peak {worker_rss}, Python parent peak {parent_rss} → {peak_rss(os.getpid())}')
            assert_reaped(retired)


def blender(archive):
    import bpy
    import gpu
    import importlib

    install = bpy.ops.extensions.package_install_files
    assert install(filepath=str(archive), repo='user_default', enable_on_install=True) == {'FINISHED'}
    module = 'bl_ext.user_default.kexedit_path'
    assert module in bpy.context.preferences.addons
    addon = importlib.import_module(module)
    assert Path(addon.__file__).resolve().is_relative_to(Path(os.environ['BLENDER_USER_RESOURCES']).resolve())
    # Blender has already resolved its own interpreter. The extension must not
    # discover a solver or an interpreter via PATH or load Python site packages.
    os.environ['PATH'] = '/nonexistent'

    def scene_snapshot():
        cube = bpy.data.objects['Cube']
        return (list(bpy.data.objects), list(bpy.data.meshes), cube.matrix_world.copy(),
                [v.co.copy() for v in cube.data.vertices])

    opener = bpy.ops.kexedit.open_path
    filters = opener.get_rna_type().properties['filter_glob'].default.split(';')
    for name, visible in [(ride.name, True), (straight.name, True), ('inverse.json', False)]:
        assert any(fnmatchcase(name, pattern) for pattern in filters) == visible, name
    assert addon.KEXEDIT_OT_open.filename_ext == '.kex'

    def open_watch(path):
        assert opener(filepath=str(path)) == {'FINISHED'}
        assert addon.overlay is None, 'Open solved synchronously or preserved stale geometry'
        assert bpy.app.timers.is_registered(addon.poll_watch)
        return addon.watch

    def status(expected):
        def at_status():
            # Background Python owns the main thread; tick the UI callback here.
            addon.poll_watch()
            return addon.watch_status == expected
        wait_for(at_status, f'Blender watch did not reach {expected}')

    original = scene_snapshot()
    with saved_ride() as path:
        open_watch(path)
        status('Live')
        assert addon.overlay.name == path.name and addon.overlay.status == 'complete at tick 650'
        assert points(addon.overlay.lines, CHORD)[0] == (0, 0, 0)
        assert path.read_bytes() == before
        window = bpy.context.window_manager.windows[0]
        area = next(area for area in window.screen.areas if area.type == 'VIEW_3D')
        view = area.spaces.active.region_3d
        with bpy.context.temp_override(window=window, area=area):
            assert bpy.ops.kexedit.frame_path() == {'FINISHED'}
        framed = view.view_location.copy(), view.view_distance
        replace(path, straight_bytes)
        status('Updating')
        assert addon.overlay is None
        status('Live')
        straight_geometry(addon.overlay.lines)
        gpu.init()
        addon.overlay.prepare_batches()
        assert len(addon.overlay.batches) == 3
        assert (view.view_location, view.view_distance) == framed, 'Live update reframed the view'
        assert path.read_bytes() == straight_bytes
        path.unlink()
        status('File missing')
        assert addon.overlay is None
        path.write_text('{"kex":2}')
        status(BAD_REVISION)
        assert addon.overlay is None and path.read_text() == '{"kex":2}'
        replace(path, before)
        status('Live')
        assert addon.overlay.status == 'complete at tick 650' and path.read_bytes() == before
        assert bpy.ops.kexedit.clear_path() == {'FINISHED'} and addon.overlay is None
        assert scene_snapshot() == original, 'Opening, following or clearing the overlay changed the scene'

    # Test every teardown with an actual indefinitely CPU-bound subprocess.
    for end in ('clear', 'reopen', 'load', 'disable'):
        with saved_ride() as path:
            gate = path.with_suffix('.gate')
            factory = addon.Watch
            addon.Watch = lambda target: factory(target, gated_command(
                Path(addon.__file__).with_name('worker.py'), gate, 'busy'))
            try:
                retired = open_watch(path)
            finally:
                addon.Watch = factory
            addon.poll_watch()
            proc = retired.process
            wait_for(gate.exists, 'Worker did not enter its CPU-bound solve')
            if end == 'clear':
                assert bpy.ops.kexedit.clear_path() == {'FINISHED'}
            elif end == 'reopen':
                active = open_watch(straight)
                assert active is not retired
                status('Live')
                straight_geometry(addon.overlay.lines)
                assert bpy.ops.kexedit.clear_path() == {'FINISHED'}
            elif end == 'load':
                blend = str(path.with_suffix('.blend'))
                assert bpy.ops.wm.save_as_mainfile(filepath=blend, copy=True) == {'FINISHED'}
                assert bpy.ops.wm.open_mainfile(filepath=blend) == {'FINISHED'}
                assert module in bpy.context.preferences.addons, 'Load did not exercise load_pre with the add-on enabled'
            else:
                assert bpy.ops.preferences.addon_disable(module=module) == {'FINISHED'}
            assert_reaped(proc)
            assert retired.poll() is None, 'Retired watch can publish or restart'
            assert addon.watch is None and addon.overlay is None
            assert not bpy.app.timers.is_registered(addon.poll_watch)
            assert path.read_bytes() == before


if 'bpy' in sys.modules:
    archive = Path(sys.argv[-1]).resolve()
    blender(archive.with_suffix('.zip') if archive.is_dir() else archive)
else:
    plain(Path(sys.argv[-1]).resolve())
assert ride.read_bytes() == before and straight.read_bytes() == straight_bytes
print('Saved ride file-follow checks passed')
