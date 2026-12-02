import { expect, test } from "bun:test";
import { tickAt } from "../trajectory/trajectory";
import { RIDE_CONSTANTS, RIDE_RATE, RIDE_START } from "../trajectory/ride.fixture";
import { bodyRates, type BodyRateSpan, solveBodyRates } from "./body-rates";

const c = Math.SQRT1_2;
const span = {
    definition: "body-rates",
    start: 0,
    end: 25,
    parameters: { pitchRadPerSecond: 1, yawRadPerSecond: -2, rollRadPerSecond: 3 },
} as const satisfies BodyRateSpan;
const solve = (authored: BodyRateSpan) => solveBodyRates(authored, {
    initial: { position: [0, 0, 0], rotation: [c, 0, 0, c], speed: 6, distance: 0 },
    rate: 50,
    constants: RIDE_CONSTANTS,
    energy: { kind: "driven", target: 10, accel: 2 },
});

test("a constant body-rate definition owns the angular components over its authored ticks", () => {
    expect(bodyRates.owns).toEqual(["pitch", "yaw", "roll"]);
    const before = structuredClone(span);
    const { length, trajectory, ride, refusal } = solve(span);
    expect(span).toEqual(before);
    expect(length).toBe(25);
    expect(refusal).toBeUndefined();
    expect(trajectory.header).toMatchObject({ rate: 50, count: 26, endTick: 25, endReason: "complete" });
    const tick = tickAt(trajectory, 25);
    expect(tick.speed).toBeCloseTo(7, 6); // driven acceleration for half a second

    // Half a second about the local axis (1, -2, -3)/sqrt(14). Compose that
    // axis-angle rotation on the right of the initial +90° turn about X.
    const k = Math.sin(Math.sqrt(14) / 4) / Math.sqrt(14);
    const w = Math.cos(Math.sqrt(14) / 4);
    const expected = [c * (w + k), c * k, -5 * c * k, c * (w - k)];
    if (!ride) throw new Error("expected the evaluated ride to publish");
    for (const rotation of [tick.rotation, tickAt(ride.trajectory(), 25).rotation]) {
        rotation.forEach((component, i) => expect(Math.abs(component - expected[i])).toBeLessThan(1e-6));
    }
});

const levelSpan = {
    definition: "body-rates",
    start: 0,
    end: RIDE_RATE,
    parameters: { pitchRadPerSecond: 0, yawRadPerSecond: 0, rollRadPerSecond: 0 },
} as const satisfies BodyRateSpan;
const levelSource = {
    initial: { ...RIDE_START, rotation: [0, 0, c, c], speed: 6 },
    rate: RIDE_RATE,
    constants: { ...RIDE_CONSTANTS, drag: 0 },
} as const;

function expectIncomingOrientation(rotation: typeof RIDE_START.rotation) {
    const incoming = levelSource.initial.rotation;
    // Compare the full quaternion (including bank), allowing either sign.
    const same = Math.hypot(...rotation.map((component, i) => component - incoming[i]));
    const opposite = Math.hypot(...rotation.map((component, i) => component + incoming[i]));
    expect(Math.min(same, opposite)).toBeLessThan(1e-6);
}

test("driven body-rate span approaches an off-tick target without overshoot", () => {
    const target = 7.125;
    const accel = 2;
    const { trajectory } = solveBodyRates(levelSpan, { ...levelSource, energy: { kind: "driven", target, accel } });
    expect(trajectory.header).toMatchObject({ endTick: levelSpan.end, endReason: "complete" });
    for (let i = 0; i <= levelSpan.end; i++) {
        const { speed, rotation } = tickAt(trajectory, i);
        expectIncomingOrientation(rotation);
        const ramp = levelSource.initial.speed + accel * i / RIDE_RATE;
        if (ramp < target) expect(speed).toBeCloseTo(ramp, 6);
        else expect(speed).toBe(target);
    }
});

test("free body-rate span coasts level against rolling loss", () => {
    const { trajectory } = solveBodyRates(levelSpan, { ...levelSource, energy: { kind: "free" } });
    expect(trajectory.header).toMatchObject({ endTick: levelSpan.end, endReason: "complete" });
    // Gravity is entirely transverse to level travel, even with bank, so dv/dt = -µg.
    const loss = levelSource.constants.friction * levelSource.constants.g;
    const v0 = levelSource.initial.speed;
    for (let i = 0; i <= levelSpan.end; i++) {
        const t = i / RIDE_RATE;
        const distance = v0 * t - 0.5 * loss * t * t;
        const tick = tickAt(trajectory, i);
        expectIncomingOrientation(tick.rotation);
        expect(tick.speed).toBeCloseTo(v0 - loss * t, 6);
        expect(tick.distance).toBeCloseTo(distance, 6);
        expect(tick.position[0]).toBe(0);
        expect(tick.position[1]).toBe(0);
        expect(tick.position[2]).toBeCloseTo(-distance, 6);
    }
});

test("unsupported single-span timing is invalid authoring", () => {
    for (const end of [0, 1.5]) expect(() => solve({ ...span, end })).toThrow("body-rates span");
});
