"""Run first with Python, then with factory background Blender, passing the unpacked extension directory."""
import fcntl
import json
import os
import shlex
import socket
import subprocess
import sys
import termios
from array import array
from contextlib import contextmanager
from fnmatch import fnmatchcase
from shutil import copyfile
from time import monotonic, sleep
from pathlib import Path
from tempfile import TemporaryDirectory

pkg = Path(sys.argv[-1]).resolve()
fixtures = Path(__file__).resolve().parents[1] / 'src/authoring'
ride = fixtures / 'first-drop.kex'
straight = fixtures / 'straight.ride.json'
before = ride.read_bytes()

def wait_for(test, message):
    deadline = monotonic() + 5
    while monotonic() < deadline:
        if test():
            return
        sleep(.02)
    raise AssertionError(message)


@contextmanager
def hosted_ride(document=None):
    with TemporaryDirectory() as directory:
        saved = Path(directory) / 'ride.kex'
        if document is None:
            copyfile(ride, saved)
        else:
            saved.write_text(json.dumps(document))
        target = str(Path(directory) / 'ride.sock')
        cli = ['bun', 'src/authoring/cli.ts']
        root = fixtures.parents[1]
        with subprocess.Popen([*cli, 'host', saved, '--target', target], cwd=root,
                              stdout=subprocess.DEVNULL) as host:
            def command(*args):
                verb, *words = args
                return subprocess.check_output([*cli, verb, '--target', target, *words], cwd=root)

            try:
                wait_for(lambda: Path(target).is_socket(), 'Host did not create its socket')
                yield target, command
            finally:
                if host.poll() is None:
                    host.terminate()


def apply_yaw(command):
    command('apply', '[{"p":["initialLanes","yaw","value"],"od":0,"oi":0.25}]')


@contextmanager
def stalled_host():
    with TemporaryDirectory() as directory, socket.socket(socket.AF_UNIX) as listener:
        target = str(Path(directory) / 'stalled.sock')
        listener.bind(target)
        listener.listen()
        listener.settimeout(5)
        yield target, listener


@contextmanager
def gated_solver(mode):
    with TemporaryDirectory() as directory:
        gate = Path(directory)
        launcher = gate / 'worker'
        script = shlex.quote(str(Path(__file__).with_name('check-follow.ts').resolve()))
        launcher.write_text(f'#!/bin/sh\nexec bun {script} "$@" {shlex.quote(directory)} {mode}\n')
        launcher.chmod(0o700)
        yield gate, launcher


def assert_reaped(watch):
    assert not Path(f'/proc/{watch.process.pid}').exists(), 'Live process survived teardown or was not reaped'
    assert watch.process.stdout.closed and watch.process.stdin.closed, 'Live pipes survived teardown'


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
    sys.path.insert(0, str(pkg))
    from live import Watch

    solver = pkg / 'kexedit-path'

    def arrives(watch, status, test):
        def consume():
            update = watch.poll()
            if update is None:
                return False
            if update[0] == 'Live':
                assert status == 'Live' and test(update[1]), 'An obsolete candidate was presented as live'
            return update[0] == status and test(update[1])

        wait_for(consume, f'Watch did not reach {status} with expected geometry')

    with stalled_host() as (target, listener):
        watch = Watch(target, solver)
        try:
            peer, _ = listener.accept()
            with peer:
                # Never deliver a response, even after the client half-closes.
                arrives(watch, 'Disconnected', lambda result: result is None)
        finally:
            watch.close()

    with hosted_ride() as (target, command):
        watch = Watch(target, solver)
        try:
            arrives(watch, 'Live', lambda result: result == native)
            apply_yaw(command)
            arrives(watch, 'Live', lambda result: result['lines'][str(0xebdbb2)] != native['lines'][str(0xebdbb2)])
            command('undo')
            arrives(watch, 'Live', lambda result: result == native)
            command('stop')
            arrives(watch, 'Disconnected', lambda result: result is None)
        finally:
            watch.close()

    for supersede in ('apply', 'stop'):
        with hosted_ride() as (target, command), gated_solver('gate') as (gate, launcher):
            watch = Watch(target, launcher)
            try:
                wait_for((gate / 'solve-1').exists, 'Initial solve did not reach its gate')
                if supersede == 'apply':
                    apply_yaw(command)
                else:
                    command('stop')
                (gate / 'release-1').touch()
                def reached_next_solve():
                    update = watch.poll()
                    assert not update or update[0] != 'Live', 'A commit during solve did not supersede it'
                    return (gate / 'solve-2').exists()

                if supersede == 'apply':
                    wait_for(reached_next_solve, 'Newer commit did not reach the solver')
                    (gate / 'release-2').touch()
                    arrives(watch, 'Live', lambda result: result == .25)
                else:
                    arrives(watch, 'Disconnected', lambda result: result is None)
                if supersede == 'apply':
                    sleep(.65)
                    assert not (gate / 'solve-3').exists(), 'Unchanged commit was solved again'
            finally:
                watch.close()
    long_ride = json.loads(ride.read_bytes())
    long_ride.update(length=100_000, transitions=[])
    long_ride['initialLanes']['pitch']['value'] = 1
    for supersede in ('apply', 'stop'):
        with hosted_ride(long_ride) as (target, command):
            watch = Watch(target, solver)
            try:
                arrives(watch, 'Updating', lambda result: result is None)
                fd = watch.process.stdout.fileno()
                capacity = fcntl.fcntl(fd, fcntl.F_GETPIPE_SZ)

                def pipe_full():
                    unread = array('i', [0])
                    fcntl.ioctl(fd, termios.FIONREAD, unread, True)
                    return unread[0] == capacity

                # Don't drain geometry until the real host has superseded the transfer.
                wait_for(pipe_full, '100,000-tick export did not fill the result pipe')
                if supersede == 'apply':
                    command('apply', '[{"p":["length"],"od":100000,"oi":650}]')
                    arrives(watch, 'Live', lambda result: result['endTick'] == 650)
                else:
                    command('stop')
                    arrives(watch, 'Disconnected', lambda result: result is None)
            finally:
                watch.close()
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
    with hosted_ride() as (target, command):
        bpy.context.window_manager.kexedit_socket = target
        follow = bpy.ops.kexedit.follow_host
        assert follow() == {'FINISHED'}

        def live_overlay():
            # Background Python owns the main thread; tick the UI callback here.
            addon.poll_watch()
            return addon.watch_status == 'Live'

        wait_for(live_overlay, 'Follow did not publish a live overlay')
        window = bpy.context.window_manager.windows[0]
        area = next(area for area in window.screen.areas if area.type == 'VIEW_3D')
        view = area.spaces.active.region_3d
        with bpy.context.temp_override(window=window, area=area):
            assert bpy.ops.kexedit.frame_path() == {'FINISHED'}
        framed = view.view_location.copy(), view.view_distance
        initial = addon.overlay.lines
        apply_yaw(command)
        wait_for(lambda: live_overlay() and addon.overlay.lines != initial,
                 'Follow did not publish edited geometry')
        assert (view.view_location, view.view_distance) == framed, 'Live update reframed the view'
        command('stop')
        wait_for(lambda: not live_overlay() and addon.watch_status == 'Disconnected',
                 'Stopped host did not disconnect in Blender')
        assert addon.overlay is None, 'Disconnected host still has a drawable overlay'
        assert bpy.ops.kexedit.clear_path() == {'FINISHED'}
        assert scene_snapshot() == original, 'Following a host changed the scene'

    def watch_target(target):
        bpy.context.window_manager.kexedit_socket = target
        assert follow() == {'FINISHED'}
        assert bpy.app.timers.is_registered(addon.poll_watch)
        return addon.watch

    def ended(retired, snapshot=None):
        assert_reaped(retired)
        assert addon.watch is None and not bpy.app.timers.is_registered(addon.poll_watch)
        assert (addon.overlay.name if addon.overlay else None) == snapshot

    # Kill and reap a process stuck inside its solve callback. The test never releases it.
    with hosted_ride() as (target, _), gated_solver('busy') as (gate, launcher):
        solver_path = addon.solver_path
        addon.solver_path = lambda: launcher
        retired = watch_target(target)
        addon.solver_path = solver_path
        wait_for((gate / 'solve-1').exists, 'Worker did not enter the CPU-bound solve')
        assert bpy.ops.kexedit.clear_path() == {'FINISHED'}
        ended(retired)

    for end in ('clear', 'snapshot', 'load', 'disable'):
        with stalled_host() as (target, listener):
            retired = watch_target(target)
            peer, _ = listener.accept()
            with peer:
                assert retired.poll() is None
                if end == 'clear':
                    assert bpy.ops.kexedit.clear_path() == {'FINISHED'}
                elif end == 'snapshot':
                    assert opener(filepath=str(straight)) == {'FINISHED'}
                elif end == 'load':
                    bpy.ops.wm.read_factory_settings(use_empty=False)
                else:
                    addon.unregister()
                ended(retired, straight.name if end == 'snapshot' else None)
                # The request already half-closed its write side. A reply failing
                # proves its read side closed too, without the test rescuing it.
                try:
                    peer.sendall(b'{"stdout":"late"}')
                except (BrokenPipeError, ConnectionResetError):
                    pass
                else:
                    raise AssertionError(f'{end}: the stalled request still accepted a reply')

assert ride.read_bytes() == before
print('Snapshot and hosted ride checks passed')
