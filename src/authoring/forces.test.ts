import { expect, test } from "bun:test";
import type { Quat } from "../path/path";
import { RIDE_CONSTANTS } from "../trajectory/ride.fixture";
import { tickAt } from "../trajectory/trajectory";
import { forces, type ForceSpan, solveForces } from "./forces";

const span = Object.freeze({
    definition: "forces",
    start: 0,
    end: 3,
    parameters: Object.freeze({ normalG: 2, lateralG: 1, rollRadPerSecond: 1 }),
} as const satisfies ForceSpan);
const upright: Quat = [0, 0, 0, 1];
const solve = (speed: number, rotation: Quat = upright, target = speed, authored: ForceSpan = span) => solveForces(authored, {
    initial: { position: [0, 0, 0], rotation, speed, distance: 0 },
    rate: 100,
    constants: { ...RIDE_CONSTANTS, g: 10, heartToCom: 0.25 },
    energy: { kind: "driven", target, accel: 25 },
});

test("constant felt forces own the angular response to each incoming state at 100 Hz", () => {
    expect(forces.id).toBe(span.definition);
    expect(forces.owns).toEqual(["pitch", "yaw", "roll"]);
    // Choose speeds by balancing COM acceleration, not by solving the policy's quadratic:
    // upright: 10 + 10.5*1 - .25*(1² + 1²) = 20 m/s² along +Y;
    // inverted: -10 + 15.625*2 - .25*(2² + 1²) = 20 m/s² along +Y.
    // Both pitches are on the low-rate branch. The lateral lever arms are
    // 10.5 - .25*1 and 15.625 - .25*2, with zero lateral gravity in both cases.
    const cases = [
        { result: solve(10.5), expected: [1, -10 / 10.25, 1] },
        { result: solve(15.625, [1, 0, 0, 0]), expected: [2, -10 / 15.125, 1] },
    ];
    for (const { result: { length, trajectory, ride, refusal }, expected } of cases) {
        expect(length).toBe(3);
        expect(refusal).toBeUndefined();
        expect(trajectory.header).toMatchObject({ rate: 100, count: 4, endTick: 3, endReason: "complete" });
        if (!ride) throw new Error("expected the evaluated ride to publish");
        for (const output of [trajectory, ride.trajectory()]) {
            tickAt(output, 1).omega.forEach((component, i) => expect(component).toBeCloseTo(expected[i], 6));
            for (let inputTick = 0; inputTick < span.end; inputTick++) {
                const { speed, rotation: [x, y, z, w] } = tickAt(output, inputTick);
                const [pitch, yaw, roll] = tickAt(output, inputTick + 1).omega;
                // Project world-up into the body using the start attitude. Add the
                // heart's transverse acceleration and the COM centripetal term
                // from the offset along local +Y. Recover felt g without solving
                // for rates or using the march's force resolver.
                const liftX = 20 * (x * y + z * w);
                const liftY = 10 * (1 - 2 * (x * x + z * z));
                const normalG = (liftY + speed * pitch - 0.25 * (pitch ** 2 + roll ** 2)) / 10;
                const lateralG = (liftX - speed * yaw + 0.25 * pitch * yaw) / 10;
                expect(normalG, `normal g at input tick ${inputTick}`).toBeCloseTo(span.parameters.normalG, 5);
                expect(lateralG, `lateral g at input tick ${inputTick}`).toBeCloseTo(span.parameters.lateralG, 5);
                expect(roll, `roll rad/s at input tick ${inputTick}`).toBeCloseTo(span.parameters.rollRadPerSecond, 6);
            }
        }
    }
});

test("crossing below the force floor refuses the next input and keeps the good prefix", () => {
    const before = structuredClone(span);
    const { length, trajectory, ride, refusal } = solve(5, upright, 4);
    expect(refusal).toEqual({ reason: "unsatisfiable", lane: "forces", quantity: "speed magnitude", tick: 1,
        need: 5, have: 4.75 });
    expect(trajectory.header).toMatchObject({ rate: 100, count: 2, endTick: 1, endReason: "unsatisfiable" });
    expect(tickAt(trajectory, 1).speed).toBe(4.75);
    expect(tickAt(trajectory, 1).distance).toBeCloseTo(0.04875, 7);
    expect(trajectory.ticks).toEqual(solve(5, upright, 4, { ...span, end: 1 }).trajectory.ticks);
    if (!ride) throw new Error("expected the good prefix to publish");
    expect(ride.trajectory().header).toMatchObject({ count: 2, endTick: 1, endReason: "unsatisfiable" });
    expect(length).toBe(3);
    expect(span).toEqual(before);
});

test("force span timing and parameters are validated as authoring", () => {
    for (const end of [0, 1.5]) expect(() => solve(10.5, upright, 10.5, { ...span, end })).toThrow("forces span");
    expect(() => solve(10.5, upright, 10.5, {
        ...span, parameters: { ...span.parameters, normalG: NaN },
    })).toThrow("forces parameters");
});
