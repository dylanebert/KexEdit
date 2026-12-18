"""Consume a file follower over nonblocking pipes; never touch the ride here."""
import json
import os
from pathlib import Path
import subprocess
import sys


WORKER = Path(__file__).with_name('worker.py')
_retired = []


def reap_workers():
    """Try waitpid without blocking, even after load or add-on disable."""
    _retired[:] = [process for process in _retired if process.poll() is None]
    return 0.1 if _retired else None


class Watch:
    def __init__(self, target, command=None):
        self.target = Path(target)
        # Official Blender supplies its bundled Python; distro Blender uses its
        # own runtime dependency. Never look up python on PATH.
        self.command = command if command is not None else (sys.executable, '-E', '-S', '-B', WORKER)
        self.process = None
        self.pending = bytearray()
        self.header = None
        self.candidate = None
        self.update = None
        self.started = self.closed = False

    def poll(self):
        if self.closed:
            return None
        try:
            if not self.started:
                self.started = True
                if not self.command[0]:
                    raise OSError('Blender Python interpreter unavailable')
                self.process = subprocess.Popen([*self.command, self.target], stdin=subprocess.PIPE,
                                                stdout=subprocess.PIPE, bufsize=0)
                for pipe in (self.process.stdin, self.process.stdout):
                    os.set_blocking(pipe.fileno(), False)
            if self.process is not None:
                return self._receive()
        except (OSError, ValueError) as error:
            self.close()
            return str(error), None

    def _receive(self):
        budget = 256 * 1024
        while True:
            if self.header is None and (end := self.pending.find(b'\n')) != -1:
                kind, status, sizes, bounds = json.loads(self.pending[:end])
                if any(size <= 0 or size % 24 for _, size in sizes):
                    raise ValueError('Invalid ride worker geometry')
                self.header = kind, status, sizes, sum(size for _, size in sizes), bounds
                del self.pending[:end + 1]
            if self.header is not None and len(self.pending) >= self.header[3]:
                update = self._message()
                if update is None:
                    # A complete candidate is staged. The worker cannot send
                    # anything more until this ACK, so the queue is settled.
                    self._ack()
                    return self._take_update()
                self.update = update
                continue
            if not budget:
                # There may still be an invalidation behind a publish marker.
                # If we're already inside geometry, its status has been read
                # and there can be no more messages until that result is ACKed.
                return self._take_update() if self.header is not None else None
            try:
                chunk = os.read(self.process.stdout.fileno(), min(budget, 64 * 1024))
            except BlockingIOError:
                # Don't expose an update while a following header is partial.
                return self._take_update() if not self.pending or self.header is not None else None
            if not chunk:
                raise ValueError('Ride worker disconnected')
            budget -= len(chunk)
            self.pending.extend(chunk)

    def _take_update(self):
        update, self.update = self.update, None
        return update

    def _message(self):
        kind, status, sizes, length, bounds = self.header
        self.header = None
        payload = memoryview(self.pending).toreadonly()
        self.pending = self.pending[length:]
        if kind == 'status':
            self.candidate = None
            return status, None
        if kind == 'publish' and self.candidate is not None:
            update, self.candidate = self.candidate, None
            return update
        if kind in ('candidate', 'error') and self.candidate is None:
            lines = {}
            offset = 0
            for rgb, size in sizes:
                lines[rgb] = payload[offset:offset + size]
                offset += size
            self.candidate = ('Live', (self.target.name, status, lines, bounds)) if kind == 'candidate' else (status, None)
            return None
        raise ValueError('Unexpected ride worker message')

    def _ack(self):
        # Only one result can be outstanding, so the one byte cannot fill stdin.
        os.write(self.process.stdin.fileno(), b'\0')

    def close(self):
        self.closed = True
        if self.process is not None:
            self.process.kill()
            self.process.stdin.close()
            self.process.stdout.close()
            _retired.append(self.process)
            self.process = None
        self.pending = bytearray()
        self.header = self.candidate = self.update = None
