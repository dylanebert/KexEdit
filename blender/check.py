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
from unittest.mock import patch

if not __debug__:
    raise SystemExit('run the file-follow checks without Python optimization')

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


def assert_reaped(proc, reap):
    def gone():
        reap()
        return not Path(f'/proc/{proc.pid}').exists()
    wait_for(gone, 'Worker survived teardown or was not reaped')
    assert proc.stdout.closed and proc.stdin.closed, 'Worker pipes survived teardown'


def responsive(action, description):
    start = monotonic()
    result = action()
    elapsed = monotonic() - start
    assert elapsed < .5, f'{description} blocked for {elapsed:.3f}s'
    return result


@contextmanager
def slow_ui_stat(path):
    original = Path.stat
    def slow(target, *args, **kwargs):
        if target == path:
            sleep(2)
        return original(target, *args, **kwargs)
    with patch.object(Path, 'stat', slow):
        yield


def points(lines, color):
    return list(struct.iter_unpack('=3f', lines[color]))


def straight_geometry(lines):
    assert points(lines, CHORD) == [(0, i / 2, 0) for i in range(12) for i in (i, i + 1)]
    assert points(lines, RIGHT)[:2] == [(0, 0, 0), (.5, 0, 0)]
    assert points(lines, UP)[-2:] == [(0, 6, 0), (0, 6, .5)]


def gated_command(worker, gate, mode):
    code = '''import sys, time
from pathlib import Path
gate, mode, script, path = sys.argv[1:]
sys.path.insert(0, str(Path(script).parent))
import worker

def pause():
    Path(gate).touch()
    while not Path(gate + '.release').exists(): time.sleep(.005)

if mode == 'open':
    open_file = worker.os.open
    def raced_open(path, flags):
        worker.os.open = open_file
        pause()
        fd = open_file(path, flags)
        Path(gate + '.opened').touch()
        while not Path(gate + '.restore').exists(): time.sleep(.005)
        return fd
    worker.os.open = raced_open
elif mode in ('probe', 'validate'):
    observe = worker.observe
    count = 0
    def slow_probe(path):
        global count
        count += 1
        if count == (1 if mode == 'probe' else 2): pause()
        return observe(path)
    worker.observe = slow_probe
else:
    read = worker.RideReader.read
    def gated_read(self, *args, **kwargs):
        worker.RideReader.read = read
        if mode == 'busy':
            Path(gate).touch()
            while True: pass
        pause()
        return read(self, *args, **kwargs)
    worker.RideReader.read = gated_read
worker.follow(Path(path))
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
    from live import Watch, WORKER, reap_workers

    @contextmanager
    def following(path, command=None):
        watch = Watch(path, command)
        try:
            yield watch
        finally:
            proc = watch.process
            responsive(watch.close, 'Close')
            if proc is not None:
                assert_reaped(proc, reap_workers)

    for mode in ('probe', 'validate'):
        with saved_ride() as path:
            gate = path.with_suffix('.gate')
            with following(path, gated_command(WORKER, gate, mode)) as watch, slow_ui_stat(path):
                responsive(watch.poll, 'Initial poll with slow ride stat')
                def blocked():
                    update = responsive(watch.poll, 'Poll with blocked filesystem worker')
                    assert not update or update[1] is None, 'Published before post-transfer probe'
                    return gate.exists()
                wait_for(blocked, 'Worker did not reach the filesystem probe')
                assert responsive(watch.poll, 'Poll during delayed probe') is None
                if mode == 'validate':
                    replace(path, straight_bytes)
                    gate.with_suffix('.gate.release').touch()
                    straight_geometry(arrives(watch, 'Live', 'complete at tick 100')[2])

    with saved_ride() as path, following(path) as watch:
        _, _, lines, box = arrives(watch, 'Live', 'complete at tick 650')
        axes = list(zip(*(p for rgb in lines for p in points(lines, rgb))))
        assert box == [list(map(min, axes)), list(map(max, axes))], 'Bounds omit drawn vertices'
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
            arrives(watch, 'Updating')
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
            sleep(.05)
            assert watch.poll() is None, 'Unchanged file was solved again'
        assert path.read_bytes() == straight_bytes

    for supersede in ('replace', 'drop'):
        with saved_ride() as path:
            gate = path.with_suffix('.gate')
            with following(path, gated_command(WORKER, gate, 'gate')) as watch:
                arrives(watch, 'Updating')
                wait_for(gate.exists, 'Worker did not reach the solve gate')
                if supersede == 'replace':
                    replace(path, straight_bytes)
                else:
                    path.unlink()
                gate.with_suffix('.gate.release').touch()
                if supersede == 'replace':
                    arrives(watch, 'Live', 'complete at tick 100')
                else:
                    arrives(watch, 'File missing')

    with saved_ride() as original:
        alias = original.with_name('selected.kex')
        other = original.with_name('other.kex')
        other.write_bytes(straight_bytes)
        alias.symlink_to(original)
        gate = original.with_suffix('.gate')
        with following(alias, gated_command(WORKER, gate, 'open')) as watch:
            arrives(watch, 'Updating')
            wait_for(gate.exists, 'Worker did not reach the open gate')
            alias.unlink()
            alias.symlink_to(other)
            gate.with_suffix('.gate.release').touch()
            wait_for(gate.with_suffix('.gate.opened').exists, 'Worker did not finish the raced open')
            alias.unlink()
            alias.symlink_to(original)
            # Both path probes see the same revision; only the open descriptor
            # reveals the transient replacement.
            gate.with_suffix('.gate.restore').touch()
            arrives(watch, 'Live', 'complete at tick 650')

    long_ride = json.loads(before)
    long_ride.update(length=100_000, transitions=[])
    long_ride['initialLanes']['pitch']['value'] = 1
    large = json.dumps(long_ride).encode()
    # Stage and ACK the old candidate, but leave its validated publish queued.
    # A later poll must see the invalidation before it can show any geometry,
    # even when the replacement is large enough to fill the result pipe.
    for document, verdict in ((straight_bytes, 'complete at tick 100'),
                              (large, 'complete at tick 100000')):
        with saved_ride() as path, following(path) as watch:
            arrives(watch, 'Updating')
            proc = watch.process
            def acknowledged():
                assert watch.poll() is None, 'Old result published before gate'
                return watch.candidate is not None
            wait_for(acknowledged, 'Old candidate was not staged')
            wait_for(lambda: unread_bytes(proc) > 0, 'Validated publish was not queued')
            publish_bytes = unread_bytes(proc)
            replace(path, document)
            capacity = fcntl.fcntl(proc.stdout.fileno(), fcntl.F_GETPIPE_SZ)
            # A short control frame can leave a partially occupied pipe page
            # alongside full pages of geometry.
            queued = publish_bytes + 1
            if document is large:
                queued = max(queued, capacity - os.sysconf('SC_PAGESIZE'))
            wait_for(lambda: unread_bytes(proc) >= queued,
                     'Newer invalidation did not queue behind publish')
            arrives(watch, 'Live', verdict)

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
                ack = watch._ack
                def replace_then_ack():
                    assert watch.candidate[0] == 'Live' and watch.candidate[1][1] == 'complete at tick 100000'
                    watch._ack = ack
                    replace(path, straight_bytes)
                    ack()
                watch._ack = replace_then_ack
                arrives(watch, 'Live', 'complete at tick 100')
            else:
                worker_rss = peak_rss(retired.pid)
                parent_rss = peak_rss(os.getpid())
                start = monotonic()
                _, _, lines, _ = arrives(watch, 'Live', 'complete at tick 100000')
                size = sum(map(len, lines.values()))
                assert size > capacity and set(lines) == {CHORD, RIGHT, UP}
                print(f'Large result: {size:,} bytes over {capacity:,}-byte pipe in {monotonic()-start:.2f}s; '
                      f'worker peak {worker_rss}, Python parent peak {parent_rss} → {peak_rss(os.getpid())}')


def blender(archive):
    import bpy
    import gpu
    import importlib

    install = bpy.ops.extensions.package_install_files
    assert install(filepath=str(archive), repo='user_default', enable_on_install=True) == {'FINISHED'}
    module = 'bl_ext.user_default.kexedit_path'
    assert module in bpy.context.preferences.addons
    addon = importlib.import_module(module)
    rows, more = addon.diagnostic_rows(BAD_REVISION, 24, len)
    assert not more and ' '.join(rows) == BAD_REVISION and all(len(row) <= 24 for row in rows)
    rows, more = addon.diagnostic_rows('W' * 2000, 24, len)
    assert more and len(rows) == 5 and all(len(row) == 24 for row in rows)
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
    window = bpy.context.window_manager.windows[0]
    area = next(area for area in window.screen.areas if area.type == 'VIEW_3D')
    view = area.spaces.active.region_3d
    camera = bpy.data.objects['Camera']
    camera_matrix, camera_lens = camera.matrix_world.copy(), camera.data.lens
    empty = json.loads((fixtures / 'stalled.kex').read_bytes())
    empty['initial']['speed'] = 0
    with saved_ride(b'{') as path:
        with bpy.context.temp_override(window=window, area=area):
            assert not bpy.ops.kexedit.frame_path.poll()
            view.view_location = (41, 42, 43)
            open_watch(path)
        wait_for(lambda: (addon.poll_watch(), addon.watch_status not in ('Updating', 'Live'))[1],
                 'Invalid initial document was not diagnosed')
        assert tuple(view.view_location) == (41, 42, 43)
        replace(path, json.dumps(empty).encode())
        status('Live')
        assert not addon.overlay.lines and tuple(view.view_location) == (41, 42, 43)
        replace(path, before)
        status('Updating')
        status('Live')
        assert addon.overlay.name == path.name and addon.overlay.status == 'complete at tick 650'
        assert points(addon.overlay.lines, CHORD)[0] == (0, 0, 0)
        assert path.read_bytes() == before
        low, high = addon.overlay.bounds
        assert all(abs(c - (a + b) / 2) < 1e-5 for c, a, b in zip(view.view_location, low, high)), 'First path did not frame'
        view.view_location = (41, 42, 43)
        view.view_distance = 99
        framed = view.view_location.copy(), view.view_distance
        replace(path, straight_bytes)
        status('Updating')
        assert addon.overlay is None
        status('Live')
        straight_geometry(addon.overlay.lines)
        gpu.init()
        assert len(list(addon.path_batches(addon.overlay.lines))) == 3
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
        assert (view.view_location, view.view_distance) == framed, 'Recovery reframed the view'
        with bpy.context.temp_override(window=window, area=area):
            view.view_perspective = 'CAMERA'
            open_watch(path)
            status('Live')
            assert view.view_perspective == 'CAMERA' and (view.view_location, view.view_distance) == framed
            assert bpy.ops.kexedit.frame_path() == {'FINISHED'}
            assert view.view_perspective == 'PERSP' and (view.view_location, view.view_distance) != framed
            assert bpy.ops.kexedit.clear_path() == {'FINISHED'} and addon.overlay is None
            assert not bpy.ops.kexedit.frame_path.poll()
        assert camera.matrix_world == camera_matrix and camera.data.lens == camera_lens
        assert scene_snapshot() == original, 'Opening, following or clearing the overlay changed the scene'

    def teardown(mode, end):
        with saved_ride() as path, slow_ui_stat(path):
            gate = path.with_suffix('.gate')
            factory = addon.Watch
            addon.Watch = lambda target: factory(target, gated_command(
                Path(addon.__file__).with_name('worker.py'), gate, mode))
            try:
                retired = open_watch(path)
            finally:
                addon.Watch = factory
            responsive(addon.poll_watch, 'Blender timer')
            proc = retired.process
            wait_for(gate.exists, f'Worker did not enter {mode}')
            responsive(addon.poll_watch, f'Blender timer during {mode}')
            if end == 'load':
                blend = str(path.with_suffix('.blend'))
                assert bpy.ops.wm.save_as_mainfile(filepath=blend, copy=True) == {'FINISHED'}

            def cancel():
                if end == 'clear':
                    assert bpy.ops.kexedit.clear_path() == {'FINISHED'}
                elif end == 'reopen':
                    assert open_watch(straight) is not retired
                elif end == 'load':
                    assert bpy.ops.wm.open_mainfile(filepath=blend) == {'FINISHED'}
                    assert module in bpy.context.preferences.addons, 'Load bypassed load_pre'
                else:
                    assert bpy.ops.preferences.addon_disable(module=module) == {'FINISHED'}

            if mode == 'probe':
                # Model a kill that cannot complete until filesystem I/O returns.
                # The real subprocess stays alive throughout the Blender operation.
                try:
                    with patch.object(proc, 'kill') as kill, patch.object(proc, 'wait', side_effect=AssertionError('UI waited for worker')):
                        responsive(cancel, end)
                        kill.assert_called_once_with()
                        assert proc.poll() is None and proc.stdout.closed and proc.stdin.closed
                        assert bpy.app.timers.is_registered(addon.reap_workers)
                finally:
                    proc.kill()
            else:
                responsive(cancel, end)
            if end == 'reopen':
                status('Live')
                straight_geometry(addon.overlay.lines)
                assert bpy.ops.kexedit.clear_path() == {'FINISHED'}
            assert_reaped(proc, addon.reap_workers)
            assert retired.poll() is None, 'Retired watch can publish or restart'
            assert addon.watch is None and addon.overlay is None
            assert not bpy.app.timers.is_registered(addon.poll_watch)
            assert path.read_bytes() == before

    for mode in ('busy', 'probe'):
        for end in ('clear', 'reopen', 'load', 'disable'):
            if module not in bpy.context.preferences.addons:
                assert bpy.ops.preferences.addon_enable(module=module) == {'FINISHED'}
            teardown(mode, end)


if 'bpy' in sys.modules:
    archive = Path(sys.argv[-1]).resolve()
    blender(archive.with_suffix('.zip') if archive.is_dir() else archive)
else:
    plain(Path(sys.argv[-1]).resolve())
assert ride.read_bytes() == before and straight.read_bytes() == straight_bytes
print('Saved ride file-follow checks passed')
