import type { Input } from "../../src/trajectory/integrator";
import type { RideSource } from "../../src/trajectory/ride";
import { sources } from "./motion-source-cases";

export const hold: Input = { omega: [0, 0, 0], a: 0 };
export type Edit = { from: number; count: number; input: Input };
const stationary = sources.stationary;
const stalled = sources["immediate-stall"];
const precision = sources.precision;
export const cases: Record<string, { source: RideSource; edits?: Edit[] }> = {
    precision: { source: precision },
    stationary: { source: stationary },
    "immediate-ignores-spacing": { source: { ...stalled, spacing: NaN } },
    "partial-force-refusal": { source: sources["partial-force-refusal"] },
    "authored-capacity": {
        source: { ...stationary, length: 2048, intents: [stationary.intents[0], ...Array(2047).fill(stalled.intents[0])] },
        edits: [
            { from: 1, count: 2047, input: hold },
            { from: 1024, count: 1, input: { omega: [0, 0, 0.1], a: 1 / 512 } },
            { from: 2048, count: 1023, input: hold },
            { from: 3071, count: 1, input: hold },
        ],
    },
    "packed-reverse-travel": {
        source: { ...stationary, length: 2, spacing: 0.5,
            initial: { ...stationary.initial, speed: 1024, distance: 2 ** 24 },
            intents: [
                { ...stationary.intents[0], energy: { kind: "driven", target: 0, accel: 1024 } },
                { ...stationary.intents[0], energy: { kind: "driven", target: -1024, accel: 1024 } },
            ] },
    },
    "packed-capacity-rounding": {
        source: { ...stationary, spacing: 0.50075,
            initial: { ...stationary.initial, speed: 1023, distance: 2 ** 24 },
            intents: [{ ...stationary.intents[0], energy: { kind: "driven", target: 0, accel: 1023 } }],
        },
        edits: [{ from: 0, count: 1, input: { ...hold, a: -1018 } }],
    },
    "path-exact-fit-and-overflow": {
        source: { ...stationary, spacing: 1 },
        edits: [2046, 2048, 0].map(a => ({ from: 0, count: 1, input: { ...hold, a } })),
    },
    "moving-zero-spacing": { source: { ...precision, spacing: 0 } },
    "stationary-zero-spacing": { source: { ...stationary, spacing: 0 } },
    "negative-zero-spacing": { source: { ...precision, spacing: -0 } },
    "negative-spacing": { source: { ...precision, spacing: -1 } },
    "nan-spacing": { source: { ...precision, spacing: NaN } },
    "infinite-spacing": { source: { ...precision, spacing: Infinity } },
    "byte-overflow": { source: { ...precision, spacing: 1e-20 } },
    "byte-overflow-at-page-boundary": { source: { ...stationary,
        initial: { ...stationary.initial, speed: 1 }, spacing: 0.5 / (1024 * 4078) } },
};

export function digest(words: string) {
    return new Bun.CryptoHasher("sha256").update(words).digest("hex");
}
