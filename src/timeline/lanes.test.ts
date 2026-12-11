import { expect, test } from "bun:test";
import { openSavedRide } from "../authoring/document";
import { projectLanes } from "./lanes";

const firstDrop = openSavedRide(await Bun.file(new URL("../authoring/first-drop.ride.json", import.meta.url)).text());
if (firstDrop.version !== 5) throw new Error("expected a v5 first drop");

test("lane projection preserves exact ticks without phantom holds at seams or in empty rows", () => {
    const [bar] = firstDrop.transitions;
    expect(projectLanes({
        ...firstDrop,
        length: 12,
        initialLanes: { pitch: firstDrop.initialLanes.pitch, roll: firstDrop.initialLanes.roll },
        transitions: [
            { ...bar, start: 8, end: 10 },
            { ...bar, start: 2, end: 3 },
            { ...bar, start: 3, end: 6 },
        ],
    })).toEqual([
        [
            { kind: "hold", quantity: "normalG", start: 0, end: 2 },
            { kind: "transition", quantity: "normalG", start: 2, end: 3 },
            { kind: "transition", quantity: "normalG", start: 3, end: 6 },
            { kind: "hold", quantity: "normalG", start: 6, end: 8 },
            { kind: "transition", quantity: "normalG", start: 8, end: 10 },
            { kind: "hold", quantity: "normalG", start: 10, end: 12 },
        ],
        [],
        [{ kind: "hold", quantity: "rollRadPerSecond", start: 0, end: 12 }],
        [],
    ]);
});

test("only driven energy draws a ride-wide target speed hold", () => {
    expect(projectLanes(firstDrop)[3]).toEqual([]);
    expect(projectLanes({ ...firstDrop, energy: { kind: "driven", target: 10, accel: 1 } })[3]).toEqual([
        { kind: "hold", quantity: "speedMps", start: 0, end: 650 },
    ]);
});
