"""Read saved ride bytes with the native solver; no Blender runtime needed."""

from array import array
import ctypes as C
import json
from pathlib import Path
import struct


class RideError(ValueError):
    """Invalid document or failed publication, not a physical refusal."""


class RideReader:
    def __init__(self, library):
        lib = C.CDLL(str(Path(library).resolve()))
        self._solve = lib.kex_ride_v1_solve
        self._solve.argtypes = (C.c_char_p, C.c_size_t)
        self._solve.restype = C.c_void_p
        self._bytes = lib.kex_ride_v1_bytes
        self._bytes.argtypes = (C.c_void_p, C.c_uint32, C.POINTER(C.c_size_t))
        self._bytes.restype = C.c_void_p
        self._free = lib.kex_ride_v1_free
        self._free.argtypes = (C.c_void_p,)
        self._free.restype = None

    def _copy(self, result, stream):
        size = C.c_size_t()
        ptr = self._bytes(result, stream, C.byref(size))
        if size.value and not ptr:
            raise RideError(f'native ride reader: missing stream {stream} data')
        return C.string_at(ptr, size.value) if size.value else b''

    def read(self, document: bytes, *, packed=False):
        """Return detached verdict metadata and RGB line pairs in Blender meters."""
        if type(document) is not bytes:
            raise TypeError('expected saved ride bytes')
        result = self._solve(document, len(document))
        if not result:
            raise RideError('native ride reader: missing result')
        try:
            metadata = json.loads(self._copy(result, 0))
            if 'error' in metadata:
                raise RideError(metadata['error'])
            poses = self._copy(result, 1)
        finally:
            self._free(result)
        path = metadata['path']
        metadata['lines'] = _lines(poses, path['spacing'], packed) if path is not None else {}
        return metadata


def _blender(x, y, z):
    return (x, -z, y)


def _lines(poses, spacing, packed):
    chords, lateral, normal = (array('f') if packed else [] for _ in range(3))

    def line(points, a, b):
        if packed:
            points.extend(a)
            points.extend(b)
        else:
            points.extend((a, b))
    previous = None
    for px, py, pz, _, x, y, z, w in struct.iter_unpack('=8f', poses):
        p = _blender(px, py, pz)
        if previous is not None:
            line(chords, previous, p)
        previous = p
        # Local +X and +Y rotated by (x, y, z, w), as in src/path/segments.ts.
        line(lateral, p, _blender(
            px + spacing * (1 - 2 * (y*y + z*z)),
            py + spacing * (2 * (x*y + w*z)),
            pz + spacing * (2 * (x*z - w*y)),
        ))
        line(normal, p, _blender(
            px + spacing * (2 * (x*y - w*z)),
            py + spacing * (1 - 2 * (x*x + z*z)),
            pz + spacing * (2 * (y*z + w*x)),
        ))
    return {rgb: points for rgb, points in (
        (0xebdbb2, chords), (0xcc241d, lateral), (0x6b9d65, normal),
    ) if points}
