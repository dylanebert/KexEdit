import { expect, test } from "bun:test";
import { openSavedRide, type LaneDocument, readPrescriptions, validateRide } from "../authoring/document";
import { accelerationTitle, curvePreview, projectLanes } from "./lanes";
import straight from "../authoring/straight.ride.json";

const firstDrop = openSavedRide(await Bun.file(new URL("../authoring/first-drop.ride.json", import.meta.url)).text());
if (firstDrop.version !== 5) throw new Error("expected a v5 first drop");

test("a lateral G display range keeps zero centered and excursions outside the viewport without rescaling other quantities", () => {
    const lanes = readPrescriptions(firstDrop).lanes;
    const mixed = { ...lanes, yaw: [
        { start: 0, end: 3, quantity: "lateralG", values: [0, 0.5, 1.25] },
        { start: 3, end: 4, quantity: "yawRadPerSecond", value: 0.75 },
    ] as const };
    const [samples, rate] = projectLanes(mixed, { lateralG: { min: -1, max: 1 } })[1];
    expect(samples.kind === "sampled" && samples.curve.map(p => p.y)).toEqual([0.5, 0.25, -0.125]);
    expect(rate).toEqual(projectLanes(mixed)[1][1]);
    expect(() => projectLanes(mixed, { lateralG: { min: 1, max: 1 } })).toThrow("lateralG");
});

function project(document: LaneDocument) {
    return projectLanes(readPrescriptions(document).lanes);
}

test("lane curves use evaluator tick centers and share a range across adjacent spans and holds", () => {
    const span = { lane: "pitch", quantity: "normalG", shape: { id: "linear", params: null } } as const;
    const [pitch, yaw, roll, speed] = project({
        ...firstDrop,
        length: 12,
        initialLanes: { ...firstDrop.initialLanes, pitch: { quantity: "normalG", value: 0 }, roll: { quantity: "rollRadPerSecond", value: 3 } },
        transitions: [
            { ...span, start: 8, end: 10, to: 0 },
            { ...span, start: 2, end: 3, to: 2 },
            { ...span, start: 3, end: 6, to: 2 },
            { ...span, lane: "roll", quantity: "rollRadPerSecond", start: 0, end: 1, to: 3 },
        ],
    });
    const hold = (start: number, end: number, y: number) => ({ kind: "hold", quantity: "normalG", start, end, y } as const);
    const transition = (start: number, end: number, heights: number[]) => ({
        kind: "transition" as const, quantity: "normalG" as const, start, end,
        curve: heights.map((y, i) => ({ tick: start + i + 0.5, y })),
    });
    const oneTick = transition(2, 3, [0.5]);
    expect(pitch).toEqual([
        hold(0, 2, 1), oneTick, transition(3, 6, [0, 0, 0]),
        hold(6, 8, 0), transition(8, 10, [0.25, 0.75]), hold(10, 12, 1),
    ]);
    expect(curvePreview(oneTick)).toEqual({
        points: "2,0.5 2.5,0.5 3,0.5", area: "M2,1 L2,0.5 2.5,0.5 3,0.5 3,1 Z",
    });
    expect(yaw).toEqual([{ kind: "hold", quantity: "lateralG", start: 0, end: 12, y: 0.5 }]);
    expect(roll).toEqual([
        { kind: "transition", quantity: "rollRadPerSecond", start: 0, end: 1, curve: [{ tick: 0.5, y: 0.5 }] },
        { kind: "hold", quantity: "rollRadPerSecond", start: 1, end: 12, y: 0.5 },
    ]);
    expect(speed).toEqual([{ kind: "free", quantity: "free", start: 0, end: 12 }]);
});

test("legacy keys retain half-open hold and interpolation boundaries", () => {
    const document = validateRide(straight);
    const span = document.spans[0];
    span.roll = [{ tick: 0, value: 0, ease: "hold" }, { tick: 10, value: 0, ease: "hold" },
        { tick: 20, value: 1, ease: "linear" }, { tick: 30, value: 2, ease: "hold" }];
    span.accel[0].ease = "linear";
    span.accel.push({ tick: 40, value: 2, ease: "hold" });
    const [, , roll, speed] = projectLanes(readPrescriptions(document).lanes);
    expect(speed.map(({ kind, start, end }) => [kind, start, end])).toEqual([["hold", 0, 40], ["hold", 40, span.end]]);
    expect(accelerationTitle(speed[0], 0.5)).toBe("Acceleration limit: 1 m/s²");
    expect(accelerationTitle(speed[0], 20.5)).toBe("Acceleration limit: 1.5 m/s²");
    expect(roll.map(({ kind, start, end }) => [kind, start, end])).toEqual([
        ["hold", 0, 10], ["hold", 10, 20], ["transition", 20, 30], ["hold", 30, span.end],
    ]);
    const ramp = roll[2];
    if (!("curve" in ramp)) throw new Error("expected a legacy roll curve");
    expect(ramp.curve[0]).toEqual({ tick: 20.5, y: 0.5 }); // Legacy samples at the input tick, not the center.
});

test("only driven energy draws a ride-wide target speed hold", () => {
    expect(project({ ...firstDrop, energy: { kind: "driven", target: 10, accel: 1 } })[3]).toEqual([
        { kind: "hold", quantity: "speedMps", start: 0, end: 650, y: 0.5,
            accelerationLimit: 1 },
    ]);
});
