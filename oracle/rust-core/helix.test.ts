import { test } from "bun:test";
import type { Intent } from "../../src/trajectory/policies";
import { adapter } from "./adapter";
import { check, compare } from "./compare";

// Integrate Rodrigues' rotation of the initial forward vector (0,0,-1)
// at unit speed around (0,1,-1)/sqrt(2). Time and station coincide.
const k = Math.SQRT2;
const position = (s: number) => {
    const along = Math.sin(k * s) / k;
    return [(Math.cos(k * s) - 1) / 2, (s - along) / 2, -(along + s) / 2];
};
const rotation = (s: number) => {
    const half = Math.sin(k * s / 2) / k;
    return [0, half, -half, Math.cos(k * s / 2)];
};

test("helical march, Hermite knots and chord placement meet separate analytic bounds", () => {
    const id = "analytic-helix";
    const { evaluateRide, resample, poseAt, tickAt, pathOffsetPose } = adapter;
    const h = 1 / 16, spacing = 3 / 32;
    const intent: Intent = { shape: { kind: "rates", omega: [0, 1, 1] }, energy: { kind: "driven", target: 1, accel: 1 } };
    const result = evaluateRide({ length: 16, intents: Array<Intent>(16).fill(intent), rate: 16, spacing,
        initial: { position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: 1, distance: 0 },
        constants: { g: 8, friction: 0, drag: 0, heartToCom: 0, mass: 1 } });
    check(id, "refusal", result.refusal, undefined);
    const ride = result.ride!;
    // Gate each packed endpoint independently: allocate 16 * 1e-9 to
    // accumulated step error and half a binary32 ULP below magnitude 1.
    const P = 16e-9 + 2 ** -25;
    const Q = 16e-9 + 2 * 2 ** -25;
    const coords = (field: string, actual: readonly number[], s: number, bound: number) => {
        for (const [axis, value] of position(s).entries())
            compare(id, `${field}.position.${axis}`, actual[axis], { kind: "scalar", value, bound });
    };
    const frame = (field: string, actual: readonly number[], s: number, bound: number, normalize: boolean) =>
        compare(id, `${field}.rotation`, actual, { kind: "quaternion", value: rotation(s), bound, normalize });
    for (const [kind, t] of [["policy", result.trajectory], ["wasm", ride.trajectory()]] as const) {
        check(id, `${kind}.prefix`, [t.header.count, t.header.endTick, t.header.endReason], [17, 16, "complete"]);
        for (let i = 0; i <= 16; i++) {
            const tick = tickAt(t, i), field = `${kind}.ticks.${i}`;
            check(id, `${field}.travel`, [tick.distance, tick.speed], [i * h, 1]);
            coords(field, tick.position, i * h, P);
            frame(field, tick.rotation, i * h, Q, false);
        }
    }
    // Cubic Hermite: convex position weights and total absolute tangent
    // weight <= h/4. A packed quaternion within Q perturbs a rotated unit
    // direction by <= (4+2Q)Q even without renormalizing; allow 5Q.
    // ||p''''|| <= k^3. The exact dyadic stations add no station error.
    const knot = P + 5 * Q * h / 4 + k ** 3 * h ** 4 / 384 + 2 ** -24 + 2 ** -40;
    // Each pose uses a tick knot or the normalized sum at a tick midpoint.
    const poseFrame = 4 * Q + 2 ** -23 + 2 ** -40;
    for (const [kind, path] of [["ts", resample(result.trajectory, spacing)], ["wasm", ride.path().path]] as const) {
        check(id, `${kind}.path.header`, path.header, { version: 1, count: 12, length: 1, spacing, aux: [] });
        for (let i = 0; i < 12; i++) {
            const s = Math.min(i * spacing, 1), pose = poseAt(path, i);
            coords(`${kind}.poses.${i}`, pose.position, s, knot);
            frame(`${kind}.poses.${i}`, pose.rotation, s, poseFrame, true);
            if (i === 11) continue;
            const width = Math.min((i + 1) * spacing, 1) - s;
            const mid = s + width / 2;
            // ||p''|| = 1 here. Chord plus interpolation rounding.
            coords(`${kind}.chords.${i}`, pathOffsetPose(path, mid, 0, [0, 0, 0]).position,
                mid, knot + width ** 2 / 8 + 2 ** -40);
        }
    }
});
