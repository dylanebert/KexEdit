import { PATH_VERSION, POSE_FLOATS, POSE_LANES, type Path, type Quat, type Vec3 } from "../../src/path/path";

export function packed(spacing: number, length: number, frame: (s: number) => { position: Vec3; rotation: Quat }): Path {
    const count = Math.ceil(length / spacing) + 1;
    const poses = new Float32Array(count * POSE_FLOATS);
    for (let i = 0; i < count; i++) {
        const { position, rotation } = frame(Math.min(i * spacing, length));
        poses.set(position, i * POSE_FLOATS + POSE_LANES.position);
        poses.set(rotation, i * POSE_FLOATS + POSE_LANES.rotation);
    }
    return { header: { version: PATH_VERSION, count, spacing, length, aux: [] }, poses };
}

const identity: Quat = [0, 0, 0, 1];
const straight = packed(1, 2.25, s => ({ position: [3, 2, -s], rotation: identity }));
const singleton = packed(1, 0, () => ({ position: [3, 2, 0], rotation: identity }));

// Same analytic helix as helix.test.ts, but round the analytic knots directly:
// no march or Hermite resampler is involved in the station test.
export const k = Math.SQRT2;
export function helixPosition(s: number): Vec3 {
    const along = Math.sin(k * s) / k;
    return [(Math.cos(k * s) - 1) / 2, (s - along) / 2, -(along + s) / 2];
}
// Rodrigues rotation around (0,1,-1)/sqrt(2), independent of quaternion math.
export function helixAxis(s: number, [x, y, z]: Vec3): Vec3 {
    const c = Math.cos(k * s), b = Math.sin(k * s) / k, d = (1 - c) * (y - z) / 2;
    return [c * x + b * (y + z), c * y - b * x + d, c * z - b * x - d];
}
export function helixRotation(s: number): Quat {
    const half = Math.sin(k * s / 2) / k;
    return [0, half, -half, Math.cos(k * s / 2)];
}
const helix = packed(3 / 32, 1, s => ({ position: helixPosition(s), rotation: helixRotation(s) }));
const flipped: Path = { ...helix, poses: helix.poses.slice() };
for (let i = 1; i < helix.header.count; i += 2) {
    const r = i * POSE_FLOATS + POSE_LANES.rotation;
    for (let j = 0; j < 4; j++) flipped.poses[r + j] *= -1;
}
const helixStations = Array.from({ length: 11 }, (_, i) => [i * 3 / 32, (i * 3 / 32 + Math.min((i + 1) * 3 / 32, 1)) / 2]).flat();
// A quarter chord distinguishes spherical interpolation from normalized linear interpolation.
helixStations.splice(1, 0, (3 / 32) / 4);

export const stationCases = [
    { id: "short-final", path: straight, directions: [1, 1], stations: [2, 2.125, 2.25] },
    { id: "straight-backing", path: straight, directions: [-1, -1], stations: [-0.5, 0, 0.5, 1, 2.25, 2.75] },
    { id: "singleton", path: singleton, directions: [-1, 1], stations: [-0.5, 0, 0.5] },
    { id: "helix", path: helix, directions: [1, -1], stations: [-0.125, ...helixStations, 1, 1.125] },
    { id: "helix-sign-flips", path: flipped, directions: [-1, 1], stations: [-0.125, ...helixStations, 1, 1.125] },
] as const;
