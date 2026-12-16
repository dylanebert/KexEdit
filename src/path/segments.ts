import { poseAt, readPath, rotate, type Path, type Vec3 } from "./path";

export const PATH_BYTES = { chord: 0xebdbb2, lateral: 0xcc241d, normal: 0x6b9d65 } as const;

/** Visit the chord and local right/up ticks at each solved pose, in world meters. */
export function visitSegments(source: Path, line: (start: Vec3, end: Vec3, color: number) => void) {
    const path = readPath(source);
    for (let i = 0; i < path.header.count; i++) {
        const { position, rotation } = poseAt(path, i);
        if (i + 1 < path.header.count) line(position, poseAt(path, i + 1).position, PATH_BYTES.chord);
        for (const [axis, color] of [[[1, 0, 0], PATH_BYTES.lateral], [[0, 1, 0], PATH_BYTES.normal]] as const) {
            const direction = rotate(rotation, axis);
            line(position, [
                position[0] + direction[0] * path.header.spacing,
                position[1] + direction[1] * path.header.spacing,
                position[2] + direction[2] * path.header.spacing,
            ], color);
        }
    }
}
