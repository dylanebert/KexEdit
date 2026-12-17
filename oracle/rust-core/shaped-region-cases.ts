import type { LaneDocument } from "../../src/authoring/document";
import firstDrop from "./canonical/first-drop.kex" with { type: "json" };

const { kex: _envelope, ...drop } = firstDrop as unknown as LaneDocument & { kex: 1 };
const linear = { id: "linear", params: null };
const oneTick = { lane: "pitch", quantity: "normalG", start: 1, end: 2, to: 6,
    shape: { id: "quadIn", params: null } } as const;
const yaw = { lane: "yaw", quantity: "lateralG", start: 1, end: 2, to: 0, shape: linear } as const;
const roll = { lane: "roll", quantity: "rollRadPerSecond", start: 3, end: 4, to: -0, shape: linear } as const;
const seams: LaneDocument = { ...drop, length: 8,
    initialLanes: { pitch: { quantity: "normalG", value: 2 }, yaw: { quantity: "lateralG", value: 0 },
        roll: { quantity: "rollRadPerSecond", value: 2 } },
    transitions: [roll, { ...oneTick, start: 5, end: 7, to: -2, shape: linear }, yaw,
        { ...oneTick, start: 2, end: 3, to: 10, shape: linear }, oneTick],
    energy: { kind: "driven", target: 12, accel: 3 },
};
const overlap = { ...seams, transitions: [
    { ...yaw, start: 2, end: 4 }, { ...oneTick, start: 2, end: 4 },
    { ...yaw, start: 0, end: 3 }, { ...oneTick, start: 0, end: 3 },
] };

export const shapedCases: Record<string, LaneDocument> = {
    "one-tick-center": { ...seams, length: 1, transitions: [{ ...oneTick, start: 0, end: 1 }] },
    "unsorted-seams": seams,
    "first-drop": drop,
    "overlap-lane-tie": overlap,
    "overlap-source-tie": { ...seams, transitions: [oneTick, { ...oneTick, end: 3 }] },
    "overlap-before-combination": { ...overlap,
        initialLanes: { pitch: seams.initialLanes.pitch, yaw: seams.initialLanes.yaw } },
    "missing-roll": { ...seams, transitions: [], initialLanes: { pitch: seams.initialLanes.pitch, yaw: seams.initialLanes.yaw } },
    "body-rates-rejected": { ...seams, transitions: [], initialLanes: {
        ...seams.initialLanes, pitch: { quantity: "pitchRadPerSecond", value: 0 },
        yaw: { quantity: "yawRadPerSecond", value: 0 },
    } },
    "position-and-speed-rejected": { ...seams, transitions: [], initialLanes: {
        ...seams.initialLanes, pitch: { quantity: "pitchRad", value: 0 },
        speed: { quantity: "speedMps", value: 12 },
    } },
    "speed-lane-rejected": { ...seams, transitions: [], initialLanes: {
        ...seams.initialLanes, speed: { quantity: "accelerationMps2", value: 1 },
    } },
};
export const decimal = (value: number) => Object.is(value, -0) ? "-0" : String(value);
