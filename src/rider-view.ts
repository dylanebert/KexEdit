import { rotate, slerp, type Vec3 } from "./path/path";
import { tickAt, type Trajectory } from "./trajectory/trajectory";

export const RiderView = { create: () => ({ active: false, orbitSmoothness: undefined as number | undefined }) };

/** The reference trajectory is at the train midpoint. Estimate eyes 0.30 m above its heartline. */
export function riderPose(trajectory: Trajectory, playhead: number) {
    const tick = Math.min(playhead, trajectory.header.endTick);
    const i = Math.floor(tick), u = tick - i;
    const a = tickAt(trajectory, i);
    const b = u === 0 ? a : tickAt(trajectory, i + 1);
    const rotation = u === 0 ? a.rotation : slerp(a.rotation, b.rotation, u);
    const offset = rotate(rotation, [0, 0.30, 0]);
    const at = (axis: number) => a.position[axis] + u * (b.position[axis] - a.position[axis]) + offset[axis];
    const position: Vec3 = [at(0), at(1), at(2)];
    return { position, rotation };
}
