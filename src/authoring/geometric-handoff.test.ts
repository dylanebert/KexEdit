import { expect, test } from "bun:test";
import { rotate, type Vec3 } from "../path/path";
import type { EnergyIntent } from "../trajectory/policies";
import { evaluateRide } from "../trajectory/ride";
import { tickAt } from "../trajectory/trajectory";
import { helixHandoff, HELIX_GEOMETRY } from "./geometric-handoff.example";
import { geometry } from "./geometry";

const forward: Vec3 = [0, 0.6, -0.8];
const up: Vec3 = [0.6, 0.64, 0.48];
const right: Vec3 = [0.8, -0.48, -0.36]; // forward × up
const zero = { pitchRadPerMeter: 0, yawRadPerMeter: 0, rollRadPerMeter: 0 };
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const aboutY = ([x, y, z]: Vec3, theta: number): Vec3 => [
    x * Math.cos(theta) + z * Math.sin(theta), y, -x * Math.sin(theta) + z * Math.cos(theta),
];
const position = (theta: number): Vec3 => [8 * (Math.cos(theta) - 1), 6 * theta, -8 * Math.sin(theta)];
const near = (actual: Vec3, expected: Vec3, label: string) => {
    // Both streams store f32 rows; allow rounding in the distance/position and rotated basis.
    expect(Math.hypot(...actual.map((value, i) => value - expected[i])), label).toBeLessThan(1e-6);
};

function outputs(result: ReturnType<typeof helixHandoff>) {
    if (!result.ride) throw new Error("expected the good prefix to publish");
    return [result.trajectory, result.ride.trajectory()];
}

for (const speed of [10, 15] as const) {
    test(`explicit handoffs follow the banked helix at ${speed} m/s`, () => {
        const result = helixHandoff(speed);
        expect(geometry.owns).toEqual(["pitch", "yaw", "roll"]);
        expect(result.length).toBe(75);
        expect(result.refusal).toBeUndefined();
        const W = speed / 10;
        // World spin is +Y; project it onto right, up and forward (not back).
        const omega: Vec3 = [right[1] * W, up[1] * W, forward[1] * W];
        // COM radius at entry, relative to the vertical axis, is (8,0,0) minus
        // the horizontal part of up. Differentiate its world orbit twice, then subtract gravity.
        const specific: Vec3 = [-(8 - up[0]) * W ** 2, 10, up[2] * W ** 2];
        expect(dot(specific, up) / 10).toBeCloseTo(0.64 - 0.42096 * W ** 2, 12);
        expect(dot(specific, right) / 10).toBeCloseTo(-0.48 - 0.60928 * W ** 2, 12);
        for (const [stream, output] of outputs(result).entries()) {
            expect(output.header).toMatchObject({ rate: 100, endTick: 75, count: 76, endReason: "complete" });
            for (let row = 0; row < output.header.count; row++) {
                const s = row * speed / 100;
                const theta = s / 10;
                const tick = tickAt(output, row);
                const label = `stream ${stream}, row ${row}`;
                near(tick.position, position(theta), `${label}: position`);
                near(rotate(tick.rotation, [0, 0, -1]), aboutY(forward, theta), `${label}: forward`);
                near(rotate(tick.rotation, [0, 1, 0]), aboutY(up, theta), `${label}: up`);
                near(tick.omega, omega, `${label}: angular rates`);
                expect(tick.speed).toBe(speed);
                expect(tick.distance).toBe(Math.fround(s));
                expect(tick.a).toBe(0);
            }
        }
    });

    test(`geometry exclusively owns inputs [20,50) and -10 g refuses the return at ${speed} m/s`, () => {
        const straight = helixHandoff(speed, zero);
        const refused = helixHandoff(speed, zero, -10);
        expect(straight.refusal).toBeUndefined();
        expect(refused.length).toBe(75);
        expect(refused.refusal).toMatchObject({ reason: "unsatisfiable", lane: "forces",
            quantity: "normal discriminant", tick: 50, need: 0 });
        const W = speed / 10;
        expect(refused.refusal?.have).toBeCloseTo(speed ** 2 - 4 * (100 + 6.4 + (0.6 * W) ** 2), 10);
        const omega: Vec3 = [right[1] * W, up[1] * W, forward[1] * W];
        const tangent = aboutY(forward, 20 * speed / 1000);
        const prefixes = outputs(refused);
        for (const [stream, output] of outputs(straight).entries()) {
            expect(output.header).toMatchObject({ rate: 100, endTick: 75, count: 76, endReason: "complete" });
            const prefix = prefixes[stream];
            expect(prefix.header).toMatchObject({ rate: 100, endTick: 50, count: 51, endReason: "unsatisfiable" });
            expect(prefix.ticks).toEqual(output.ticks.subarray(0, prefix.ticks.length));
            for (let row = 0; row < output.header.count; row++) {
                const straightTicks = Math.max(0, Math.min(row - 20, 30));
                const shift = straightTicks * speed / 100;
                const theta = (row - straightTicks) * speed / 1000;
                const want = position(theta);
                const tick = tickAt(output, row);
                const label = `stream ${stream}, row ${row}`;
                near(tick.position, [want[0] + tangent[0] * shift, want[1] + tangent[1] * shift,
                    want[2] + tangent[2] * shift], `${label}: translated helix`);
                near(rotate(tick.rotation, [0, 0, -1]), aboutY(forward, theta), `${label}: forward`);
                near(rotate(tick.rotation, [0, 1, 0]), aboutY(up, theta), `${label}: up`);
                // Row 0 duplicates the first input. Row 20 still carries force;
                // row 50 still carries geometry. Force resumes in row 51, from pose 50.
                near(tick.omega, row > 20 && row <= 50 ? [0, 0, 0] : omega, `${label}: owning input`);
            }
        }
    });
}

test("return forces resolve against the changed lift after pitch-only geometry", () => {
    const speed = 10;
    const pitchRadPerMeter = 0.1;
    const result = helixHandoff(speed, { ...zero, pitchRadPerMeter });
    expect(result.refusal).toBeUndefined();
    const beta = 30 * speed / 100 * pitchRadPerMeter;
    // A local +X turn keeps right fixed and rotates up toward back, whose y is -.6.
    // Unlike the tangent witness, this changes the initial lift seen by return forces.
    const liftY = up[1] * Math.cos(beta) - forward[1] * Math.sin(beta);
    for (const output of outputs(result)) {
        const [pitch, yaw, roll] = tickAt(output, 51).omega;
        expect(rotate(tickAt(output, 50).rotation, [0, 1, 0])[1]).toBeCloseTo(liftY, 6);
        expect(pitch).not.toBeCloseTo(right[1], 2);
        // Recover specific force without solving the policy's quadratic.
        expect(liftY + (speed * pitch + pitch ** 2 + roll ** 2) / 10).toBeCloseTo(0.64 - 0.42096, 6);
        expect(right[1] - yaw * (speed + pitch) / 10).toBeCloseTo(-0.48 - 0.60928, 6);
        expect(roll).toBeCloseTo(0.6, 6);
    }
});

test("per-meter geometry rejects free roll, a speed ramp, and non-forward cruise", () => {
    const shape = geometry.resolve(HELIX_GEOMETRY);
    const solve = (speed: number, energy: EnergyIntent) => evaluateRide({
        length: 1, intents: [{ shape, energy }], rate: 100,
        initial: { position: [0, 0, 0], rotation: [0, 0, 0, 1], speed, distance: 0 },
        constants: { g: 10, heartToCom: -1, mass: 500, friction: 0, drag: 0 },
    });
    expect(() => solve(10, { kind: "free" })).toThrow("only driven forward cruise");
    expect(() => solve(10, { kind: "driven", target: 15, accel: 1 })).toThrow("only driven forward cruise");
    for (const speed of [0, -10])
        expect(() => solve(speed, { kind: "driven", target: speed, accel: 1 })).toThrow("only driven forward cruise");
    expect(() => geometry.resolve({ ...HELIX_GEOMETRY, yawRadPerMeter: NaN })).toThrow("geometry parameters");
});
