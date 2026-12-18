import { type Path, poseAt, rotate, slerp, type Vec3 } from "./path";
import { TICK_FLOATS, TICK_LANES, type Trajectory } from "../trajectory/trajectory";

/** Sample the solved path by metres, extending either endpoint along its traversal tangent. */
function sample(path: Path, station: number, directions: readonly [number, number]): ReturnType<typeof poseAt> {
    const { count, length, spacing } = path.header;
    if (count === 1 || station <= 0 || station >= length) {
        const end = station > 0 && count > 1;
        const { position, rotation } = poseAt(path, end ? count - 1 : 0);
        const offset = (station - (end ? length : 0)) * directions[end ? 1 : 0];
        const forward = rotate(rotation, [0, 0, -1]);
        return { position: [position[0] + forward[0] * offset, position[1] + forward[1] * offset,
            position[2] + forward[2] * offset], rotation };
    }
    const i = Math.min(Math.floor(station / spacing), count - 2);
    const t = (station - i * spacing) / (Math.min((i + 1) * spacing, length) - i * spacing);
    const a = poseAt(path, i), b = poseAt(path, i + 1);
    const lerp = (axis: number) => a.position[axis] + t * (b.position[axis] - a.position[axis]);
    return { position: [lerp(0), lerp(1), lerp(2)], rotation: slerp(a.rotation, b.rotation, t) };
}

/** Pose an asset on a nonempty path. Station and wheelbase are metres; offset is local (+Y up).
 * Endpoint travel directions are +1 along the frame's forward axis and -1 when backing up. */
export function pathOffsetPose(path: Path, station: number, wheelbase: number, offset: Vec3,
    directions: readonly [number, number] = [1, 1]): ReturnType<typeof poseAt> {
    const rear = sample(path, station - wheelbase / 2, directions);
    const front = wheelbase === 0 ? rear : sample(path, station + wheelbase / 2, directions);
    const rotation = slerp(rear.rotation, front.rotation, 0.5);
    const [x, y, z] = rotate(rotation, offset);
    return { position: [
        (rear.position[0] + front.position[0]) / 2 + x,
        (rear.position[1] + front.position[1]) / 2 + y,
        (rear.position[2] + front.position[2]) / 2 + z,
    ], rotation };
}

/** Match the published path's unsigned arclength, including reversals and a nonzero initial distance. */
export function stationsAtTicks({ ticks, header }: Pick<Trajectory, "ticks"> & { header: Pick<Trajectory["header"], "count"> }) {
    const stations = new Float64Array(header.count);
    let first = 0, last = 0, hasForward = false;
    for (let i = 1; i < stations.length; i++) {
        const lane = i * TICK_FLOATS + TICK_LANES.distance;
        const travel = ticks[lane] - ticks[lane - TICK_FLOATS];
        stations[i] = stations[i - 1] + Math.abs(travel);
        if (travel !== 0) {
            last = Math.sign(travel);
            if (first === 0) first = last;
            if (travel > 0) hasForward = true;
        }
    }
    // Flipping offsets mid-ride would jump cars between branches at a curved reversal.
    const order = first < 0 && !hasForward ? -1 : 1;
    return { stations, order, directions: [first || 1, last || 1] as const };
}
