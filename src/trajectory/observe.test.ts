import { expect, test } from "bun:test";
import { solveRide } from "../authoring/document";
import { defaultLaneSelectors, observationSeries } from "../timeline/observations";
import { type Input, march } from "./integrator";
import { bendDistance, bendDocument, bendObservation } from "./observation.fixture";
import { observeTrajectory } from "./observe";
import { TICK_FLOATS, TICK_LANES } from "./trajectory";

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

test("a forward launch covers moving stations but not the zero-speed origin", () => {
    const input: Input = { omega: [0, 2, 0], a: 20 };
    const t = march({ ...bendDocument.initial, speed: 0, distance: 0 }, [input, input], 100, bendDocument.constants);
    const station = t.ticks[TICK_FLOATS + TICK_LANES.distance];
    expect(observeTrajectory(t, station)(0)).toMatchObject({ speedMps: 0, lateral: 0 });
    expect(observeTrajectory(t, -station)(1)).toBeNull();
    expect(observeTrajectory(t, station / 2)(1)?.lateral).toBeCloseTo(-(0.2 * 2) / Math.sqrt(1.5) / 10, 7);
    expect(observeTrajectory(t)(0)).toMatchObject({ speedMps: 0, lateral: 0 });
});

test("strictly forward travel is required only for a nonzero offset", () => {
    for (const speed of [-4, 0, 4]) {
        const t = march({ ...bendDocument.initial, speed, distance: 0 },
            [{ omega: [0, 0, 0], a: speed === 4 ? -800 : 0 }], 100, bendDocument.constants);
        expect(observeTrajectory(t)(0)).toMatchObject({ speedMps: speed, normal: 1 });
        expect(() => observeTrajectory(t, 1)).toThrow("forward traversal");
    }
});
