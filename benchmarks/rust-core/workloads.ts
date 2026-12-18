import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openSavedRide, saveKex, type SampledDocument } from "../../src/authoring/document";
import { frameQuat } from "../../src/path/path";
import { constants } from "../../src/trajectory/fixtures.fixture";
import type { Input, State } from "../../src/trajectory/integrator";

export const ROWS = 5000;
const angle = 0.3;
export const initial: State = {
    position: [3, 40, -2],
    rotation: frameQuat(
        [0.6 * Math.cos(angle), Math.sin(angle), -0.8 * Math.cos(angle)],
        [-0.6 * Math.sin(angle), Math.cos(angle), 0.8 * Math.sin(angle)],
    ),
    speed: 20,
    distance: 0,
};
// Same resolved workload as execution.test.ts; its angular rates also seed the long document.
export const inputs = (): Input[] => Array.from({ length: ROWS }, (_, i) => ({
    omega: [0.3 * Math.sin(i / 300), 0.5 * Math.cos(i / 500), 0.2 * Math.sin(i / 900)],
    a: 0.5 * Math.sin(i / 700),
}));

export type Size = "short" | "long";
export type Side = 0 | 1;

export function documents(size: Size): [string, string] {
    if (size === "short") {
        const base = readFileSync("src/authoring/first-drop.kex", "utf8");
        const edit = openSavedRide(base);
        assert.equal(edit.version, 5);
        const shape = edit.transitions[1].shape;
        assert(shape.id === "bezier" && Array.isArray(shape.params));
        const [first, second] = shape.params;
        const changed = { ...shape, params: [first + 0.001, second] };
        edit.transitions[1] = { ...edit.transitions[1], shape: changed };
        return [base, saveKex(edit)];
    }
    const rows = inputs();
    const span = { start: 0, end: ROWS };
    const pitch = rows.map(r => r.omega[0]);
    const doc: SampledDocument = {
        version: 6, length: ROWS, constants,
        initial: { position: initial.position, rotation: initial.rotation, speed: initial.speed },
        lanes: {
            pitch: [{ ...span, quantity: "pitchRadPerSecond", values: pitch }],
            yaw: [{ ...span, quantity: "yawRadPerSecond", values: rows.map(r => r.omega[1]) }],
            roll: [{ ...span, quantity: "rollRadPerSecond", values: rows.map(r => r.omega[2]) }],
            speed: [{ ...span, quantity: "speedMps", values: rows.map(() => 20), accelerationLimit: 1 }],
        },
    };
    const base = saveKex(doc);
    pitch[3500] = 0.4;
    return [base, saveKex(doc)];
}

export const directReplacement = (base: Input): Input => ({ omega: [0.4, -0.1, 0.3], a: -0.25 + base.a });
