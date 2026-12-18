"""One disposable solve, run by the Python interpreter supplied with Blender."""
import json
import os
from pathlib import Path
import stat
import sys

from live import RETRY, file_revision
from native import RideReader


def solve(path, expected):
    # The file may have been replaced since the UI checked it. Never wait on a FIFO.
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK), 'rb') as saved:
        info = os.fstat(saved.fileno())
        if not stat.S_ISREG(info.st_mode) or file_revision(info) != expected:
            raise SystemExit(RETRY)
        document = saved.read()
        if file_revision(os.fstat(saved.fileno())) != expected:
            raise SystemExit(RETRY)
    return RideReader(Path(__file__).with_name('libkexedit_authoring.so')).read(document, packed=True)


def main(path, expected):
    try:
        result = solve(path, expected)
    except FileNotFoundError:
        raise SystemExit(RETRY) from None
    except (OSError, ValueError) as error:
        status = str(error)
        lines = {}
        ready = False
    else:
        status = f"{result['endReason']} at tick {result['endTick']}"
        lines = {rgb: memoryview(points).cast('B') for rgb, points in result['lines'].items()}
        ready = True
    header = json.dumps([ready, status, [(rgb, len(data)) for rgb, data in lines.items()]])
    blocks = [memoryview(header.encode() + b'\n'), *lines.values()]
    # Write header and payload together without copying the geometry into a frame.
    while blocks:
        count = os.writev(sys.stdout.fileno(), blocks)
        while blocks and count >= len(blocks[0]):
            count -= len(blocks.pop(0))
        if blocks:
            blocks[0] = blocks[0][count:]


if __name__ == '__main__':
    main(sys.argv[1], tuple(json.loads(sys.argv[2])))
