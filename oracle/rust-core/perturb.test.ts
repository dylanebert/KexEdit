import { expect, test } from "bun:test";
import { compare, type Rule } from "./compare";

const controls: { id: string; field: string; good: unknown; bad: unknown; rule: Rule; at: string }[] = [
    { id: "floor", field: "refusal", good: { tick: 0 }, bad: { tick: 1 },
        rule: { kind: "exact", value: { tick: 0 } }, at: "refusal.tick" },
    { id: "signed-zero", field: "sample", good: -0, bad: 0, rule: { kind: "exact", value: -0 }, at: "sample" },
    { id: "canonical", field: "stdout", good: Uint8Array.of(123, 125, 10), bad: Uint8Array.of(123, 125, 32),
        rule: { kind: "bytes", hex: "7b7d0a" }, at: "stdout[2]" },
    { id: "restart", field: "ticks", good: new Uint8Array([0, 0, 0, 128]), bad: new Uint8Array(4),
        rule: { kind: "bytes", hex: "00000080" }, at: "ticks[3]" },
    { id: "quarter-roll", field: "ticks.1.omega.2", good: Math.fround(Math.PI / 2), bad: Math.PI / 2 + 2 ** -23,
        rule: { kind: "scalar", value: Math.PI / 2, bound: 2 ** -24 }, at: "ticks.1.omega.2" },
    { id: "quarter-roll", field: "poses.1.rotation", good: [0, 0, Math.sin(Math.PI / 8), -Math.cos(Math.PI / 8)], bad: [0, 0, 0, 1],
        rule: { kind: "quaternion", value: [0, 0, -Math.sin(Math.PI / 8), Math.cos(Math.PI / 8)], bound: 2 ** -19, normalize: true }, at: "poses.1.rotation" },
    { id: "quarter-roll", field: "ticks.1.rotation", good: [0, 0, -Math.SQRT1_2, Math.SQRT1_2], bad: [0, 0, -0.7071, 0.7071],
        rule: { kind: "quaternion", value: [0, 0, -Math.SQRT1_2, Math.SQRT1_2], bound: 2 ** -22, normalize: false }, at: "ticks.1.rotation" },
];
for (const { id, field, good, bad, rule, at } of controls) test(`${id}: rejects perturbation at ${at}`, () => {
    compare(id, field, good, rule);
    expect(() => compare(id, field, bad, rule)).toThrow(`${id} ${at}:`);
});

test("bounded fields do not accept nonfinite values or a non-unit frame", () => {
    const scalar = { kind: "scalar", value: 0, bound: 1 } as const;
    for (const n of [NaN, Infinity, -Infinity]) expect(() => compare("finite", "scalar", n, scalar)).toThrow("finite scalar:");
    expect(() => compare("unit", "frame", [0, 0, 0, 2], {
        kind: "quaternion", value: [0, 0, 0, 1], bound: 0, normalize: true,
    })).toThrow("unit frame: non-unit quaternion");
});
