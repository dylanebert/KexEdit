import type { RideSource } from "../../src/trajectory/ride";
import type { Intent } from "../../src/trajectory/policies";

const hold: Intent = { shape: { kind: "rates", omega: [0, 0, 0] }, energy: { kind: "driven", target: 0, accel: 1 } };
const force: Intent = { ...hold, shape: { kind: "forces", normal: 1, lateral: 0, roll: 0 } };
const stall: Intent = { ...hold, energy: { kind: "free" } };
const geometry: Intent = { ...stall, shape: { kind: "geometry", radiansPerMeter: [0, 0, 0] } };
const precise: Intent = { shape: { kind: "rates", omega: [0.1, -0.2, Math.PI / 2] }, energy: { kind: "driven", target: 1, accel: 0.3 } };
const base: RideSource = {
    length: 1, intents: [hold], rate: 1,
    initial: { position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: 0, distance: 0 },
    constants: { g: 9.81, heartToCom: 0, friction: 0, drag: 0, mass: 1 },
};
const badState = { ...base.initial, position: [Infinity, 0, 0] } satisfies RideSource["initial"];
const badConstants = { ...base.constants, mass: 0 };
export const sources: Record<string, RideSource> = Object.fromEntries(Object.entries({
    precision: { intents: [precise] },
    stationary: {},
    "immediate-stall": { intents: [stall] },
    "immediate-force-refusal": { intents: [force] },
    "partial-force-refusal": { length: 3, intents: [precise, force, geometry] },
    "normal-discriminant": { intents: [{ ...force, shape: { kind: "forces", normal: 2, lateral: 0, roll: 0 } }],
        initial: { ...base.initial, speed: 5 }, constants: { ...base.constants, heartToCom: 1 } },
    "nonfinite-refusal": { intents: [{ ...force, shape: { kind: "forces", normal: 2, lateral: 0, roll: 0 } }],
        initial: { ...base.initial, speed: 5 }, constants: { ...base.constants, heartToCom: 1, g: 1e308 } },
    "rail-constant": { constants: { ...base.constants, heartToRail: -1.25 } },
    "zero-length": { length: 0, intents: [] },
    "negative-length": { length: -1 },
    "fractional-length": { length: 1.5 },
    "nonfinite-length": { length: Infinity },
    "count-before-rate": { length: 2, rate: NaN },
    "rate-before-policy": { rate: 0, intents: [geometry] },
    "negative-rate": { rate: -1 },
    "nan-rate": { rate: NaN },
    "infinite-rate": { rate: Infinity },
    "policy-before-publication": { intents: [geometry], initial: badState, constants: badConstants },
    "constants-before-rows": { initial: badState, constants: badConstants },
    "invalid-row-on-refusal": { intents: [stall], initial: badState },
}).map(([id, patch]) => [id, { ...base, ...patch }]));

const bits = new DataView(new ArrayBuffer(8));
export function word(n: number): string {
    if (Number.isNaN(n)) return "nan";
    bits.setFloat64(0, n);
    return bits.getBigUint64(0).toString(16).padStart(16, "0");
}

export function constants({ g, heartToCom, heartToRail, friction, drag, mass }: RideSource["constants"]) {
    return [word(g), word(heartToCom), heartToRail === undefined ? "absent" : word(heartToRail),
        word(friction), word(drag), word(mass)];
}
