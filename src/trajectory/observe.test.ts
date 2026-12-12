import { expect, test } from "bun:test";
import { solveRide } from "../authoring/document";
import { defaultLaneSelectors, observationSeries } from "../timeline/observations";
import { march } from "./integrator";
import { bendDistance, bendDocument, bendObservation } from "./observation.fixture";
import { observeTrajectory } from "./observe";

const trajectory = solveRide(bendDocument).trajectory;

test("station forces use displaced geometry with current speed and acceleration", () => {
    for (const [tick, station] of [[10, 0.255], [40, 0.255], [25, 0.25]]) {
        const now = tick / 100;
        const read = observeTrajectory(trajectory, bendDistance(station) - bendDistance(now));
        const expected = bendObservation(now, station);
        expect(read(tick)).toEqual({
            normal: expect.closeTo(expected.normal, 6), lateral: expect.closeTo(expected.lateral, 6),
            rollRadPerSecond: expect.closeTo(expected.rollRadPerSecond, 6), speedMps: expected.speedMps,
            longitudinal: expect.closeTo(2 + (6 / 13) * (1 - Math.cos(Math.sqrt(13) * station)), 6),
        });
    }
});

test("series are replaceable, come in quantity units, and preserve uncovered ticks", () => {
    const read = observeTrajectory(trajectory, -1);
    const defaults = observationSeries(read);
    expect(Object.values(defaults).map(x => x.quantity)).toEqual(["normalG", "lateralG", "rollRadPerSecond", "speedMps"]);
    expect(Object.values(defaults).map(x => x.valueAt(0))).toEqual([null, null, null, null]);
    expect(defaults.speed.valueAt(25)).toBe(9);
    expect(defaults.pitch.valueAt(25)).toBe(read(25)!.normal);
    const alternate = observationSeries(read, { ...defaultLaneSelectors,
        pitch: { quantity: "normalG", value: sample => sample.longitudinal },
    });
    expect(alternate.pitch.valueAt(25)).toBe(read(25)!.longitudinal);
    expect(alternate.pitch.valueAt(51)).toBeNull();
    expect(observeTrajectory(trajectory, 1)(50)).toBeNull();
    expect(observeTrajectory(trajectory)(50)?.speedMps).toBe(14);
});

test("strictly forward travel is required only for a nonzero offset", () => {
    for (const speed of [-4, 0, 4]) {
        const t = march({ ...bendDocument.initial, speed, distance: 0 },
            [{ omega: [0, 0, 0], a: speed === 4 ? -800 : 0 }], 100, bendDocument.constants);
        expect(observeTrajectory(t)(0)).toMatchObject({ speedMps: speed, normal: 1 });
        expect(() => observeTrajectory(t, 1)).toThrow("forward traversal");
    }
});
