"""Observe and solve one selected file outside Blender's UI process."""
import json
import os
from pathlib import Path
from select import select
import stat
import sys

from native import RideReader


def revision(info):
    if not stat.S_ISREG(info.st_mode):
        raise ValueError('Not a regular file')
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def observe(path):
    try:
        return revision(path.stat())
    except FileNotFoundError:
        return 'File missing'
    except (OSError, ValueError) as error:
        return str(error)


def read_document(path, expected):
    # An atomic replacement can happen between stat and open. Never wait on a FIFO.
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK), 'rb') as saved:
        if revision(os.fstat(saved.fileno())) != expected:
            return None
        document = saved.read()
        return document if revision(os.fstat(saved.fileno())) == expected else None


def bounds(lines):
    low, high = [float('inf')] * 3, [-float('inf')] * 3
    for points in lines.values():
        for axis in range(3):
            values = points[axis::3]
            low[axis] = min(low[axis], min(values))
            high[axis] = max(high[axis], max(values))
    return (low, high) if lines else None


def send(kind, status=None, lines=None, box=None):
    lines = lines or {}
    header = json.dumps([kind, status, [(rgb, len(data)) for rgb, data in lines.items()], box])
    blocks = [memoryview(header.encode() + b'\n'), *lines.values()]
    while blocks:
        count = os.writev(sys.stdout.fileno(), blocks)
        while blocks and count >= len(blocks[0]):
            count -= len(blocks.pop(0))
        if blocks:
            blocks[0] = blocks[0][count:]


def candidate(reader, path, observed):
    try:
        document = read_document(path, observed)
        if document is None:
            return False
        result = reader.read(document, packed=True)
    except (OSError, ValueError) as error:
        send('error', str(error))
    else:
        status = f"{result['endReason']} at tick {result['endTick']}"
        lines = result['lines']
        send('candidate', status, {rgb: memoryview(points).cast('B') for rgb, points in lines.items()}, bounds(lines))
    return True


def follow(path):
    reader = RideReader(Path(__file__).with_name('libkexedit_authoring.so'))
    current = None
    while True:
        observed = observe(path)
        if observed != current:
            if isinstance(observed, str):
                send('status', observed)
                current = observed
            else:
                send('status', 'Updating')
                current = None
                if candidate(reader, path, observed):
                    # The pipe may have been full before Blender staged the result.
                    # Only a probe after its ACK can authorize publication.
                    if sys.stdin.buffer.read(1) != b'\0':
                        return
                    if observe(path) == observed:
                        send('publish')
                        current = observed
        # The parent may have exited without running Blender's exit handler.
        if select([sys.stdin], [], [], .1)[0]:
            return


if __name__ == '__main__':
    try:
        follow(Path(sys.argv[1]))
    except BrokenPipeError:
        pass
