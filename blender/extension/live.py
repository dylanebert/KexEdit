"""Follow one saved file without solving or waiting for pipe data on the UI thread."""
import json
import os
from pathlib import Path
import stat
import subprocess
import sys


WORKER = Path(__file__).with_name('worker.py')


RETRY = 75


def file_revision(info):
    if not stat.S_ISREG(info.st_mode):
        raise ValueError('Not a regular file')
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


class Watch:
    def __init__(self, target, command=None):
        self.target = Path(target)
        # Official Blender uses its bundled interpreter here; distro Blender uses
        # its own Python runtime dependency. Never look up python on PATH.
        self.command = command if command is not None else (sys.executable, '-E', '-S', '-B', WORKER)
        self.current = None
        self.process = None
        self.pending = bytearray()
        self.closed = False

    def poll(self):
        if self.closed:
            return None
        try:
            observed = file_revision(self.target.stat())
        except (OSError, ValueError) as error:
            observed = 'File missing' if isinstance(error, FileNotFoundError) else str(error)
        if observed != self.current:
            self._retire()
            self.current = observed
            if isinstance(observed, str):
                return observed, None
            try:
                if not self.command[0]:
                    raise OSError('Blender Python interpreter unavailable')
                self.process = subprocess.Popen([*self.command, self.target, json.dumps(observed)],
                                                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, bufsize=0)
                os.set_blocking(self.process.stdout.fileno(), False)
            except OSError as error:
                self._retire()
                return str(error), None
            return 'Updating', None
        if self.process is None:
            return None
        try:
            update = self._receive()
        except (OSError, ValueError) as error:
            update = str(error), None
        if update is None:
            return None
        self._retire()
        if update == ('Updating', None):
            # The worker opened a different revision, or it changed during read.
            self.current = None
            return update
        # Recheck after the entire transfer, not just before draining it. The
        # producer cannot authorize publication: it may have been backpressured.
        try:
            if file_revision(self.target.stat()) == observed:
                return update
        except (OSError, ValueError):
            pass
        self.current = None
        return None

    def _receive(self):
        budget = 256 * 1024
        while budget:
            try:
                chunk = os.read(self.process.stdout.fileno(), min(budget, 64 * 1024))
            except BlockingIOError:
                return None
            if not chunk:
                code = self.process.poll()
                if code is None:
                    return None
                if code == RETRY:
                    return 'Updating', None
                if code != 0:
                    return f'Ride worker exited ({code})', None
                return self._decode()
            budget -= len(chunk)
            self.pending.extend(chunk)
        return None

    def _decode(self):
        end = self.pending.index(b'\n')
        ready, status, sizes = json.loads(self.pending[:end])
        offset = end + 1
        data = memoryview(self.pending).toreadonly()
        lines = {}
        for rgb, size in sizes:
            if size <= 0 or size % 24 or offset + size > len(data):
                raise ValueError('Invalid ride worker geometry')
            lines[rgb] = data[offset:offset + size]
            offset += size
        if offset != len(data):
            raise ValueError('Unexpected ride worker output')
        return ('Live', (self.target.name, status, lines)) if ready else (status, None)

    def _retire(self):
        if self.process is not None:
            self.process.kill()
            self.process.wait()
            self.process.stdout.close()
            self.process = None
        self.pending = bytearray()

    def close(self):
        self.closed = True
        self._retire()
