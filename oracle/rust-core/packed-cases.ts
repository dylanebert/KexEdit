import type { State } from "../../src/trajectory/integrator";
import type { Intent } from "../../src/trajectory/policies";
import { laneOf, TICK_FLOATS, type RideConstants, type TrajectoryHeader } from "../../src/trajectory/trajectory";

const initial: State = { position: [-0, 2, 0], rotation: [-0, 0, 0, -1], speed: 8, distance: -0 };
const constants: RideConstants = { g: 10, heartToCom: -1, mass: 500, friction: 0, drag: 0 };
const driven = (target: number, roll = 0): Intent => ({
    shape: { kind: "rates", omega: [-0, 0, roll] }, energy: { kind: "driven", target, accel: 4 },
});
const free: Intent = { shape: { kind: "rates", omega: [0, 0, 0] }, energy: { kind: "free" } };
const forces: Intent = { shape: { kind: "forces", normal: -2, lateral: 0, roll: 0 }, energy: free.energy };
const stopped = { ...initial, speed: -0 };

export const cases = [
    { id: "changing", initial, rate: 2, constants: { ...constants, heartToRail: -0, friction: 0.03125, drag: 0.0001220703125 },
        intents: [driven(9, 0.25), driven(8, -0.5), driven(8, 0.125)] },
    { id: "stalled-prefix", initial: { ...initial, speed: 1 }, rate: 2,
        constants: { ...constants, heartToRail: -1.25 }, intents: [driven(0), free, driven(8)] },
    { id: "unsatisfiable-prefix", initial, rate: 4, constants, intents: [driven(7), forces, driven(8), free] },
    { id: "initial-stall", initial: stopped, rate: 100, constants, intents: [free, driven(8)] },
    { id: "initial-force-refusal", initial: stopped, rate: 100, constants, intents: [forces, driven(8)] },
    { id: "stationary-complete", initial: stopped, rate: 100, constants, intents: [driven(0)] },
    { id: "float32-overflow", initial: { ...initial, position: [2 ** 128, 0, 0] }, rate: 100,
        constants, intents: [driven(8)] },
    { id: "overflow-on-refusal", initial: { ...stopped, distance: -(2 ** 128) }, rate: 100,
        constants, intents: [forces] },
    { id: "empty-intents", initial, rate: 100, constants, intents: [] },
];

export function headerWords(h: TrajectoryHeader): readonly (number | string)[] {
    const c = h.constants;
    return [h.version, h.count, h.rate, h.endReason, h.endTick, c.g, c.heartToCom,
        c.heartToRail ?? "absent", c.friction, c.drag, c.mass];
}

export const word = (n: number | string) => Object.is(n, -0) ? "-0" : String(n);

export function bits(ticks: Float32Array): number[] {
    return Array.from(new Uint32Array(ticks.buffer, ticks.byteOffset, ticks.length));
}

export function compareRows(id: string, actual: number[], expected: number[]) {
    if (actual.length !== expected.length) throw new Error(`${id}: ${actual.length} floats, expected ${expected.length}`);
    for (let i = 0; i < expected.length; i++) {
        if (actual[i] === expected[i]) continue;
        const lane = i % TICK_FLOATS;
        throw new Error(`${id}: tick ${Math.floor(i / TICK_FLOATS)} lane ${laneOf(lane)} (float ${lane}): ` +
            `0x${actual[i].toString(16)}, expected 0x${expected[i].toString(16)}`);
    }
}
