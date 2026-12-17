// Run this file from the same relative location in the inventory pin to capture the corpus.
import { frameQuat, POSE_FLOATS, POSE_LANES, type Quat, type Vec3 } from "../../src/path/path";
import { constants } from "../../src/trajectory/fixtures.fixture";
import { resample } from "../../src/trajectory/resample";
import { TICK_FLOATS, TICK_LANES, TRAJECTORY_VERSION } from "../../src/trajectory/trajectory";

export const layout = {
    tick: [TICK_FLOATS, TICK_LANES.position, TICK_LANES.rotation, TICK_LANES.distance],
    pose: [POSE_FLOATS, POSE_LANES.position, POSE_LANES.w, POSE_LANES.rotation],
};

const angle = (s: number) => s / Math.sqrt(5);
export const helixPosition = (s: number): Vec3 => [2 * Math.cos(angle(s)), angle(s), -2 * Math.sin(angle(s))];
const helixFrame = (s: number): Quat => {
    const c = Math.cos(angle(s)), t = Math.sin(angle(s));
    return frameQuat([-2 * t / Math.sqrt(5), 1 / Math.sqrt(5), -2 * c / Math.sqrt(5)], [c, 0, -t]);
};

if (import.meta.main) {
    const identity: Quat = [0, 0, 0, 1];
    const roll: Quat = [0, 0, 1, 0];
    const cases: Record<string, [number, number[], Vec3[], Quat[]]> = {
        gap: [0.5, [0, 0, 1, 1, 1, 2.25, 2.25],
            [0, 0, -1, -1, -1, -2.25, -2.25].map(z => [0, 0, z]),
            [roll, identity, identity, [1, 0, 0, 0], roll, roll, identity]],
        stationary: [0.5, [0, 0, 0], [[1, 2, 3], [1, 2, 3], [1, 2, 3]], [roll, identity, roll]],
        reversal: [0.5, [0, 1, -0.25], [[0, 0, 0], [0, 0, -1], [0, 0, 0.25]], [identity, identity, identity]],
        "sign-flipped quarter-roll": [0.5, [0, 1], [[0, 0, 0], [0, 0, -1]], [identity, [0, 0, Math.SQRT1_2, -Math.SQRT1_2]]],
    };
    const distances = Array.from({ length: 18 }, (_, i) => i / 4);
    cases.helix = [0.375, distances, distances.map(helixPosition), distances.map(helixFrame)];
    const bits = (data: Float32Array) => Array.from(new Uint32Array(data.buffer, data.byteOffset, data.length));
    for (const [name, [spacing, distances, positions, rotations]] of Object.entries(cases)) {
        const count = distances.length;
        const ticks = new Float32Array(count * TICK_FLOATS);
        for (let i = 0; i < count; i++) {
            const o = i * TICK_FLOATS;
            ticks.set(positions[i], o + TICK_LANES.position);
            ticks.set(rotations[i], o + TICK_LANES.rotation);
            ticks[o + TICK_LANES.distance] = distances[i];
        }
        const path = resample({ header: { version: TRAJECTORY_VERSION, count, rate: 1, endReason: "complete", endTick: count - 1, constants }, ticks }, spacing);
        console.log(JSON.stringify({ name, layout, ticks: bits(ticks), header: path.header, poses: bits(path.poses) }));
    }
}
