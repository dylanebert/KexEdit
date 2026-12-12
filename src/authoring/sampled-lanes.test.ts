import { expect, test } from "bun:test";
import { openSavedRide, resolveRide, saveRide, type SampledDocument } from "./document";
import { RIDE_CONSTANTS } from "../trajectory/ride.fixture";
import { accelerationTitle, projectLanes } from "../timeline/lanes";

const document: SampledDocument = {
    version: 6, length: 3, constants: RIDE_CONSTANTS,
    initial: { position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: 10 },
    lanes: {
        pitch: [{ start: 0, end: 3, quantity: "pitchRadPerSecond", values: [0.1, 0.2, 0.15] }],
        yaw: [{ start: 0, end: 3, quantity: "yawRadPerSecond", values: [0.3, 0.4, 0.5] }],
        roll: [{ start: 0, end: 3, quantity: "rollRadPerSecond", values: [-0.1, 0.1, 0.2] }],
        speed: [{ start: 0, end: 2, quantity: "speedMps", values: [10, 12], accelerationLimit: [1, 20] },
            { start: 2, end: 3, quantity: "free" }],
    },
};

test("sampled lanes survive save/reopen and supply both the march and one preview per region", () => {
    const reopened = openSavedRide(saveRide(document));
    expect(reopened).toEqual(document);
    const { intents, lanes } = resolveRide(reopened);
    expect(intents).toEqual([
        { shape: { kind: "rates", omega: [0.1, 0.3, -0.1] }, energy: { kind: "driven", target: 10, accel: 1 } },
        { shape: { kind: "rates", omega: [0.2, 0.4, 0.1] }, energy: { kind: "driven", target: 12, accel: 20 } },
        { shape: { kind: "rates", omega: [0.15, 0.5, 0.2] }, energy: { kind: "free" } },
    ]);
    const [pitch, yaw, roll, speed] = projectLanes(lanes);
    expect([pitch.length, yaw.length, roll.length, speed.length]).toEqual([1, 1, 1, 2]);
    expect(pitch[0]).toMatchObject({ kind: "sampled", start: 0, end: 3,
        curve: [{ tick: 0.5, y: 1 }, { tick: 1.5, y: 0 }, { tick: 2.5, y: expect.closeTo(0.5) }] });
    const reversed: SampledDocument = { ...document, lanes: { ...document.lanes, speed: [
        { start: 0, end: 2, quantity: "speedMps", values: [10, 12], accelerationLimit: [20, 1] },
        { start: 2, end: 3, quantity: "free" },
    ] } };
    const reversedRide = resolveRide(reversed);
    expect(reversedRide.intents.map(intent => intent.energy)).toEqual([
        { kind: "driven", target: 10, accel: 20 }, { kind: "driven", target: 12, accel: 1 }, { kind: "free" },
    ]);
    const reversedSpeed = projectLanes(reversedRide.lanes)[3];
    expect(reversedSpeed).toHaveLength(speed.length);
    expect(reversedSpeed[0]).toMatchObject({ curve: [{ tick: 0.5, y: 1 }, { tick: 1.5, y: 0 }] });
    expect([0.5, 1.5].map(tick => accelerationTitle(speed[0], tick))).toEqual([
        "Acceleration limit: 1 m/s²", "Acceleration limit: 20 m/s²",
    ]);
    expect([0.5, 1.5].map(tick => accelerationTitle(reversedSpeed[0], tick))).toEqual([
        "Acceleration limit: 20 m/s²", "Acceleration limit: 1 m/s²",
    ]);
    expect(accelerationTitle(speed[1])).toBeUndefined();
    expect(speed[1]).toEqual({ kind: "free", quantity: "free", start: 2, end: 3 });
});

test("saved sampled lanes reject gaps, overlaps, and missing or non-finite values", () => {
    const bad = (speed: unknown[]) => () => openSavedRide(JSON.stringify({ ...document, lanes: { ...document.lanes, speed } }));
    expect(bad([])).toThrow("lanes.speed: missing coverage at tick 0");
    expect(bad([document.lanes.speed[1]])).toThrow("starting at tick 0");
    expect(bad([document.lanes.speed[0], { start: 1, end: 3, quantity: "free" }])).toThrow("starting at tick 2");
    const first = document.lanes.speed[0];
    expect(bad([{ ...first, values: [10] }, document.lanes.speed[1]])).toThrow("expected 2 components");
    expect(bad([{ ...first, values: [10, Infinity] }, document.lanes.speed[1]])).toThrow("expected a finite number");
});

test("covered but unsupported combinations fail resolution, not as a physical refusal", () => {
    const unsupported = openSavedRide(saveRide({ ...document, lanes: { ...document.lanes,
        pitch: [{ start: 0, end: 3, quantity: "normalG", values: [1, 1, 1] }],
    } }));
    expect(() => resolveRide(unsupported)).toThrow("tick 0: unsupported lane combination (normalG, yawRadPerSecond, rollRadPerSecond)");
});
