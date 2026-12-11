import { expect, test } from "bun:test";
import { openSavedRide, type LaneDocument } from "../authoring/document";
import { evaluateLanes } from "../authoring/shaped-transitions";
import { curvePreview, projectLanes } from "./lanes";

const firstDrop = openSavedRide(await Bun.file(new URL("../authoring/first-drop.ride.json", import.meta.url)).text());
if (firstDrop.version !== 5) throw new Error("expected a v5 first drop");

function project(document: LaneDocument) {
    const samples = evaluateLanes(document.length, document.transitions, {
        linear: () => (u, from, to) => from + u * (to - from),
    }, document.initialLanes);
    return projectLanes(document, samples);
}

test("lane curves use evaluator tick centers and share a range across adjacent spans and holds", () => {
    const span = { lane: "pitch", quantity: "normalG", shape: { id: "linear", params: null } } as const;
    const [pitch, yaw, roll, speed] = project({
        ...firstDrop,
        length: 12,
        initialLanes: { pitch: { quantity: "normalG", value: 0 }, roll: { quantity: "rollRadPerSecond", value: 3 } },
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
    expect(yaw).toEqual([]);
    expect(roll).toEqual([
        { kind: "transition", quantity: "rollRadPerSecond", start: 0, end: 1, curve: [{ tick: 0.5, y: 0.5 }] },
        { kind: "hold", quantity: "rollRadPerSecond", start: 1, end: 12, y: 0.5 },
    ]);
    expect(speed).toEqual([]);
});

test("only driven energy draws a ride-wide target speed hold", () => {
    const unprescribed = { ...firstDrop, transitions: [], initialLanes: {} };
    expect(project(unprescribed)[3]).toEqual([]);
    expect(project({ ...unprescribed, energy: { kind: "driven", target: 10, accel: 1 } })[3]).toEqual([
        { kind: "hold", quantity: "speedMps", start: 0, end: 650, y: 0.5 },
    ]);
});
