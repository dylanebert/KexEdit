import { expect, test } from "bun:test";
import { resolveLaneIntent } from "./lane-resolution";
import { builtInShapes } from "./shape-definitions";
import { evaluateLanes, type LaneValues, type ShapedTransition } from "./shaped-transitions";

const initial: LaneValues = {
    pitch: { quantity: "normalG", value: 0 },
    yaw: { quantity: "lateralG", value: 0.25 },
    roll: { quantity: "rollRadPerSecond", value: -0.5 },
};
const upstream = {
    lane: "pitch", quantity: "normalG", start: 1, end: 3, to: 2,
    shape: { id: "linear", params: null },
} as const satisfies ShapedTransition;
const cubic = {
    ...upstream, start: 5, end: 7, to: 6, shape: { id: "bezier", params: [10, -2] },
} as const satisfies ShapedTransition;
const sample = (...spans: ShapedTransition[]) => evaluateLanes(12, spans, builtInShapes, initial)
    .map(tick => tick.pitch?.value);

test("holds initial and destination values and samples half-open spans at tick centers", () => {
    const values = sample(cubic, upstream);
    expect(values.slice(0, 5), "initial, tick centers, and gap hold").toEqual([0, 0.5, 1.5, 2, 2]);
    expect(values.slice(7), "final destination hold").toEqual([6, 6, 6, 6, 6]);
    const smoothstep = sample({ ...upstream, shape: { id: "smoothstep", params: null } });
    expect(smoothstep.slice(1, 3), "smoothstep centers").toEqual([0.3125, 1.6875]);
});

const presetCases = {
    sineInOut: (u: number, from: number, to: number) => from + (to - from) * Math.sin(Math.PI * u / 2) ** 2,
    quadIn: (u: number, from: number, to: number) => from + (to - from) * u ** 2,
    quadOut: (u: number, from: number, to: number) => to - (to - from) * (1 - u) ** 2,
    smootherstep: (u: number, from: number, to: number) => from + (to - from) * (6 * u ** 5 - 15 * u ** 4 + 10 * u ** 3),
};

for (const [id, closedForm] of Object.entries(presetCases)) {
    const from = upstream.to, to = -3;
    test(`preset ${id} matches its closed form at tick centers`, () => {
        const start = 4, end = 12;
        const values = sample(upstream, { ...upstream, start, end, to, shape: { id, params: null } });
        const errors = values.slice(start, end).map((value, k) =>
            Math.abs((value ?? NaN) - closedForm((k + 0.5) / (end - start), from, to)));
        expect(Math.max(...errors), `${id} maximum tick-center error`).toBeLessThan(1e-12);
    });
    // 0.7 + (0.1 - 0.7) rounds away from 0.1, so only an exact endpoint blend passes.
    test(`preset ${id} returns the incoming endpoint exactly`, () => {
        expect(builtInShapes[id](null)(0, 0.7, 0.1)).toBe(0.7);
    });
    test(`preset ${id} returns the destination endpoint exactly`, () => {
        expect(builtInShapes[id](null)(1, 0.7, 0.1)).toBe(0.1);
    });
}

test("an upstream edit changes only the cubic's incoming endpoint contribution", () => {
    const baseline = sample(upstream, cubic);
    const edited = sample({ ...upstream, to: 4 }, cubic);
    expect(edited[5]! - baseline[5]!, "incoming endpoint weight at u=1/4").toBe(2 * 0.75 ** 3);
    expect(edited[6]! - baseline[6]!, "incoming endpoint weight at u=3/4").toBe(2 * 0.25 ** 3);
    expect(edited[7], "unchanged absolute destination").toBe(baseline[7]);
});

test("resizing preserves shape at the same normalized times", () => {
    const baseline = sample(upstream, cubic);
    const resized = sample(upstream, { ...cubic, end: 11 });
    expect([resized[6], resized[9]], "normalized quarter and three-quarter samples").toEqual(baseline.slice(5, 7));
    expect(resized[11], "destination holds at the resized end").toBe(6);
});

test("rejects endpoint violations and same-lane overlap with distinct causes", () => {
    const shape = { id: "wrong", params: null };
    expect(() => evaluateLanes(12, [{ ...cubic, shape }], {
        wrong: () => (_u, from) => from,
    }, initial)).toThrow("pitch [5, 7): shape wrong violates destination endpoint");
    expect(() => evaluateLanes(12, [{ ...cubic, shape }], {
        wrong: () => (_u, _from, to) => to,
    }, initial)).toThrow("pitch [5, 7): shape wrong violates incoming endpoint");
    expect(() => sample(upstream, { ...cubic, start: 2 })).toThrow("pitch [2, 7): overlapping transitions");
});

test("rejects a same-lane quantity handoff without an incoming conversion", () => {
    expect(() => sample({ ...upstream, quantity: "pitchRadPerSecond" }))
        .toThrow("pitch [1, 3): unsupported quantity handoff from normalG to pitchRadPerSecond");
});

test("endpoint error is accepted just inside 1e-12 and rejected just outside", () => {
    const span = { ...upstream, shape: { id: "offset", params: null } };
    const evaluate = (error: number) => evaluateLanes(12, [span], {
        offset: () => (u, from, to) => u === 0 ? from + error : (1 - u) * from + u * to,
    }, initial);
    expect(() => evaluate(0.99e-12), "incoming endpoint just inside tolerance").not.toThrow();
    expect(() => evaluate(1.01e-12), "incoming endpoint just outside tolerance")
        .toThrow("pitch [1, 3): shape offset violates incoming endpoint");
});

test("joint dispatch preserves all three lane prescriptions and rejects unqualified combinations", () => {
    const energy = { kind: "free" } as const;
    const [tick] = evaluateLanes(1, [{ ...upstream, start: 0, end: 1 }, {
        ...upstream, lane: "yaw", quantity: "lateralG", start: 0, end: 1, to: 0.5,
    }], builtInShapes, initial);
    expect(resolveLaneIntent(0, tick, energy)).toEqual({
        shape: { kind: "forces", normal: 1, lateral: 0.375, roll: -0.5 }, energy,
    });
    expect(() => resolveLaneIntent(0, { ...tick, speed: { quantity: "speedMps", value: 7 } }, energy))
        .toThrow("tick 0: unsupported lane combination (normalG, lateralG, rollRadPerSecond, speedMps)");
});

const step = (u: number, from: number, to: number) => u === 0 ? from : u === 1 ? to : NaN;
const refusals: [string, () => unknown, string][] = [
    ["non-positive length", () => evaluateLanes(0, [], builtInShapes, initial),
        "expected a positive integer tick length"],
    ["fractional length", () => evaluateLanes(4.5, [], builtInShapes, initial),
        "expected a positive integer tick length"],
    ["unsafe length", () => evaluateLanes(2 ** 53, [], builtInShapes, initial),
        "expected a positive integer tick length"],
    ["unknown lane", () => sample({ ...upstream, lane: "heave" } as unknown as ShapedTransition),
        "unknown lane heave"],
    ["transition without an initial value", () => sample({ ...upstream, lane: "speed", quantity: "speedMps" }),
        "speed: missing initial value"],
    ["initial quantity outside its lane", () => evaluateLanes(12, [], builtInShapes, {
        pitch: { quantity: "lateralG", value: 0 },
    } as unknown as LaneValues), "pitch: invalid initial prescription"],
    ["non-finite initial value", () => evaluateLanes(12, [], builtInShapes, {
        pitch: { quantity: "normalG", value: NaN },
    }), "pitch: invalid initial prescription"],
    ["end past the ride", () => sample({ ...upstream, end: 13 }), "pitch [1, 13): invalid tick bounds"],
    ["empty span", () => sample({ ...upstream, start: 3, end: 3 }), "pitch [3, 3): invalid tick bounds"],
    ["negative start", () => sample({ ...upstream, start: -1 }), "pitch [-1, 3): invalid tick bounds"],
    ["fractional start", () => sample({ ...upstream, start: 1.5 }), "pitch [1.5, 3): invalid tick bounds"],
    ["fractional end", () => sample({ ...upstream, end: 3.5 }), "pitch [1, 3.5): invalid tick bounds"],
    ["non-finite destination", () => sample({ ...upstream, to: Infinity }),
        "pitch [1, 3): non-finite destination"],
    ["unknown shape", () => sample({ ...upstream, shape: { id: "nope", params: null } }),
        "pitch [1, 3): unknown shape nope"],
    ["destination endpoint just outside 1e-12", () => evaluateLanes(12, [{ ...upstream, shape: { id: "off", params: null } }], {
        off: () => (u, from, to) => u === 1 ? to + 1.01e-12 : (1 - u) * from + u * to,
    }, initial), "pitch [1, 3): shape off violates destination endpoint"],
    ["non-finite interior sample", () => evaluateLanes(12, [{ ...upstream, shape: { id: "step", params: null } }], {
        step: () => step,
    }, initial), "pitch [1, 3): shape step is non-finite at tick 1"],
    ["invalid shape parameters", () => sample({ ...upstream, shape: { id: "bezier", params: [1] } }),
        "pitch [1, 3): shape bezier: bezier expects two finite absolute controls"],
    ["a shape throwing while sampled", () => evaluateLanes(12, [{ ...upstream, shape: { id: "throws", params: null } }], {
        throws: () => (u, from, to) => {
            if (u !== 0 && u !== 1) throw new Error("interior unsupported");
            return u === 0 ? from : to;
        },
    }, initial), "pitch [1, 3): shape throws: interior unsupported"],
    ["incoming endpoint just below 1e-12", () => evaluateLanes(12, [{ ...upstream, shape: { id: "under", params: null } }], {
        under: () => (u, from, to) => u === 0 ? from - 1.01e-12 : (1 - u) * from + u * to,
    }, initial), "pitch [1, 3): shape under violates incoming endpoint"],
    ["a NaN incoming endpoint", () => evaluateLanes(12, [{ ...upstream, shape: { id: "nan", params: null } }], {
        nan: () => (u, from, to) => u === 0 ? NaN : (1 - u) * from + u * to,
    }, initial), "pitch [1, 3): shape nan violates incoming endpoint"],
    ["a NaN destination endpoint", () => evaluateLanes(12, [{ ...upstream, shape: { id: "nan", params: null } }], {
        nan: () => (u, from, to) => u === 1 ? NaN : (1 - u) * from + u * to,
    }, initial), "pitch [1, 3): shape nan violates destination endpoint"],
    ["an infinite interior sample", () => evaluateLanes(12, [{ ...upstream, shape: { id: "spike", params: null } }], {
        spike: () => (u, from, to) => u === 0 ? from : u === 1 ? to : Infinity,
    }, initial), "pitch [1, 3): shape spike is non-finite at tick 1"],
    ["a lane named by an inherited key", () => sample({ ...upstream, lane: "constructor" } as unknown as ShapedTransition),
        "unknown lane constructor"],
    ["a shape named by an inherited key", () => sample({ ...upstream, shape: { id: "toString", params: null } }),
        "pitch [1, 3): unknown shape toString"],
    ["bezier with three controls", () => sample({ ...upstream, shape: { id: "bezier", params: [1, 2, 3] } }),
        "pitch [1, 3): shape bezier: bezier expects two finite absolute controls"],
    ["bezier with array-like controls", () => sample({
        ...upstream, shape: { id: "bezier", params: { 0: 1, 1: 2, length: 2 } },
    }), "pitch [1, 3): shape bezier: bezier expects two finite absolute controls"],
    ["bezier with a string control", () => sample({ ...upstream, shape: { id: "bezier", params: ["1", 2] } }),
        "pitch [1, 3): shape bezier: bezier expects two finite absolute controls"],
    ["bezier with a non-finite second control", () => sample({
        ...upstream, shape: { id: "bezier", params: [1, Infinity] },
    }), "pitch [1, 3): shape bezier: bezier expects two finite absolute controls"],
    ["a preset with parameters", () => sample({ ...upstream, shape: { id: "linear", params: 1 } }),
        "pitch [1, 3): shape linear: linear expects null parameters"],
    ["resolving pitch angle as normal force", () => resolveLaneIntent(0, {
        ...initial, pitch: { quantity: "pitchRad", value: 1.2 },
    }, { kind: "free" }), "tick 0: unsupported lane combination (pitchRad, lateralG, rollRadPerSecond, none)"],
    ["resolving without a yaw prescription", () => resolveLaneIntent(0, { ...initial, yaw: undefined },
        { kind: "free" }), "tick 0: unsupported lane combination (normalG, none, rollRadPerSecond, none)"],
    ["resolving roll angle as roll rate", () => resolveLaneIntent(0, {
        ...initial, roll: { quantity: "rollRad", value: 3 },
    }, { kind: "free" }), "tick 0: unsupported lane combination (normalG, lateralG, rollRad, none)"],
];
for (const [name, run, message] of refusals) {
    test(`refuses ${name}`, () => expect(run).toThrow(message));
}

for (const [name, thrown] of [
    ["an unprintable thrown value", Object.create(null)],
    ["an Error with an unprintable message",
        Object.defineProperty(new Error(), "message", { value: Object.create(null) })],
] as const) test(`refuses ${name} with its locus and original cause`, () => {
    let error: unknown;
    try {
        evaluateLanes(12, [{ ...upstream, shape: { id: "opaque", params: null } }], {
            opaque: () => { throw thrown; },
        }, initial);
    } catch (caught) { error = caught; }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("pitch [1, 3): shape opaque: unprintable thrown value");
    expect((error as Error).cause, "original thrown value").toBe(thrown);
});

test("destination endpoint error just inside 1e-12 is accepted", () => {
    expect(() => evaluateLanes(12, [{ ...upstream, shape: { id: "off", params: null } }], {
        off: () => (u, from, to) => u === 1 ? to + 0.99e-12 : (1 - u) * from + u * to,
    }, initial)).not.toThrow();
});
