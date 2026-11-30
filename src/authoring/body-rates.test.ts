import { expect, test } from "bun:test";
import { tickAt } from "../trajectory/trajectory";
import { RIDE_CONSTANTS } from "../trajectory/ride.fixture";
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

test("unsupported single-span timing is invalid authoring", () => {
    for (const end of [0, 1.5]) expect(() => solve({ ...span, end })).toThrow("body-rates span");
});
