import type { PrescriptionLanes } from "../../src/authoring/prescriptions";

const forcePitch = { start: 0, end: 4, quantity: "normalG", value: 1 } as const;
const forceYaw = { start: 0, end: 4, quantity: "lateralG", value: 0 } as const;
const rateRoll = { start: 0, end: 4, quantity: "rollRadPerSecond", value: -0 } as const;
const free = { start: 0, end: 4, quantity: "free" } as const;
const forces = { pitch: [forcePitch], yaw: [forceYaw], roll: [rateRoll], speed: [free] };
const mixed = [{ ...forceYaw, quantity: "yawRadPerSecond" as const }];

export const regionCases: readonly { id: string; length: number; lanes: PrescriptionLanes }[] = [
    {
        id: "staggered seams", length: 10, lanes: {
            pitch: [
                { ...forcePitch, end: 1 },
                { start: 1, end: 4, quantity: "normalG", values: [-0, 2, 3] },
                { start: 4, end: 7, quantity: "pitchRadPerSecond", values: [0.125, 0.25, -0] },
                { start: 7, end: 10, quantity: "pitchRadPerMeter", values: [0.01, 0.02, 0.03] },
            ],
            yaw: [
                { ...forceYaw, end: 2 },
                { start: 2, end: 4, quantity: "lateralG", values: [-0.5, 0.5] },
                { start: 4, end: 7, quantity: "yawRadPerSecond", value: -0 },
                { start: 7, end: 10, quantity: "yawRadPerMeter", value: -0.04 },
            ],
            roll: [
                { ...rateRoll, end: 3 },
                { start: 3, end: 7, quantity: "rollRadPerSecond", values: [0.3, 0.4, 0.5, 0.6] },
                { start: 7, end: 10, quantity: "rollRadPerMeter", values: [-0, 0.08, 0.09] },
            ],
            speed: [
                { start: 0, end: 2, quantity: "free" },
                { start: 2, end: 5, quantity: "speedMps", values: [12, -0, 13], accelerationLimit: [1, -0, 3] },
                { start: 5, end: 8, quantity: "speedMps", value: 13, accelerationLimit: [4, 5, 6] },
                { start: 8, end: 10, quantity: "speedMps", values: [13, 14], accelerationLimit: -0 },
            ],
        },
    },
    { id: "pitch before yaw", length: 4, lanes: { ...forces, pitch: [], yaw: [] } },
    { id: "yaw before roll", length: 4, lanes: { ...forces, yaw: [], roll: [] } },
    { id: "roll before speed", length: 4, lanes: { ...forces, roll: [], speed: [] } },
    { id: "speed before unsupported combination", length: 4, lanes: { ...forces, yaw: mixed, speed: [] } },
    { id: "unsupported combination", length: 4, lanes: { ...forces, yaw: mixed } },
    {
        id: "bad suffix after force refusal", length: 4, lanes: {
            ...forces, speed: [{ ...free, end: 2 }, { ...free, start: 3 }],
        },
    },
];
