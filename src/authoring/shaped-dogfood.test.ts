import { expect, test } from "bun:test";
import { plateauShapes } from "./plateau.example";
import { builtInShapes } from "./shape-definitions";
import { evaluateLanes, type ShapedTransition } from "./shaped-transitions";

function pitch(start: number, end: number, to: number, shape: ShapedTransition["shape"]): ShapedTransition {
    return { lane: "pitch", quantity: "normalG", start, end, to, shape };
}

const initial = { pitch: { quantity: "normalG", value: 1 } } as const;

test("absolute Bézier controls produce an excursion even with equal endpoints", () => {
    const samples = evaluateLanes(8, [pitch(0, 8, 1, { id: "bezier", params: [5, 5] })], builtInShapes, initial);
    expect(samples, "equal-endpoint excursion sample count").toHaveLength(8);
    for (const [tick, { pitch }] of samples.entries()) {
        const u = (tick + 0.5) / 8;
        expect(pitch?.value, `equal-endpoint excursion at tick ${tick}`).toBeCloseTo(1 + 12 * u * (1 - u), 12);
    }
});

// Values at distances 0.5, 1.5, 2.5, 3.5 ticks into either side of the seam.
// Lagrange interpolation gives the cubic's value and inward derivative at distance zero.
function seam([a, b, c, d]: number[], direction: number) {
    return [(35 * a - 35 * b + 21 * c - 5 * d) / 16,
        direction * (-71 * a + 141 * b - 93 * c + 23 * d) / 24];
}

test("unequal-duration Béziers join at one value and one slope per tick", () => {
    // The cubics reduce to 1 + u² and 2 + 4u + u³, respectively.
    const samples = evaluateLanes(12, [
        pitch(0, 4, 2, { id: "bezier", params: [1, 4 / 3] }),
        pitch(4, 12, 7, { id: "bezier", params: [10 / 3, 14 / 3] }),
    ], builtInShapes, initial).map(({ pitch }) => pitch?.value ?? NaN);
    for (const [side, [value, slope]] of [
        ["incoming", seam(samples.slice(0, 4).reverse(), -1)],
        ["outgoing", seam(samples.slice(4, 8), 1)],
    ] as const) {
        expect(Math.max(Math.abs(value - 2), Math.abs(slope - 0.5)), `${side} seam value and slope`).toBeLessThan(1e-12);
    }
});

test("a registered plateau adds a symmetric amplitude to a changing baseline", () => {
    const samples = evaluateLanes(8, [pitch(0, 8, 2, { id: "plateau", params: 0.75 })], plateauShapes, initial);
    expect(samples, "plateau sample count").toHaveLength(8);
    for (const [tick, { pitch }] of samples.entries()) {
        const u = (tick + 0.5) / 8;
        const edge = (Math.min(tick, 7 - tick) + 0.5) / 8;
        expect(pitch?.value, `plateau at tick ${tick}`).toBeCloseTo(1 + u + 0.75 * (1 - Math.exp(-120 * edge ** 3)), 12);
    }
});

test("a registered shape that ignores its destination is invalid authoring", () => {
    const definitions = { ...plateauShapes, ignoresDestination: () => (_u: number, from: number) => from };
    expect(() => evaluateLanes(8, [pitch(0, 8, 2, { id: "ignoresDestination", params: null })], definitions, initial))
        .toThrow("pitch [0, 8): shape ignoresDestination violates destination endpoint");
});
