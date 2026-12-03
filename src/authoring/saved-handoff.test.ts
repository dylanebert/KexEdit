import { expect, test } from "bun:test";
import { rotate, type Vec3 } from "../path/path";
import { tickAt } from "../trajectory/trajectory";
import { setSavedSpanParameter, undoSavedSpanParameter } from "./commands";
import { openSavedRide, resolveRide, saveRide, solveRide } from "./document";
import { HELIX_GEOMETRY, helixForces, helixHandoff } from "./geometric-handoff.example";

const bytes = await Bun.file(new URL("./geometric-handoff.ride.json", import.meta.url)).text();

function fixture() {
    const doc = openSavedRide(bytes);
    if (doc.version !== 4) throw new Error("expected the v4 fixture");
    return doc;
}

test("saved handoff canonical replay expands only the ticks each span owns", () => {
    const { version, initial, constants, spans, energy } = fixture();
    const doc = openSavedRide(JSON.stringify({ energy, spans, constants, initial, version }));
    expect(saveRide(doc)).toBe(bytes);
    const resolved = resolveRide(doc);
    expect(resolved).toMatchObject({ rate: 100, length: 75, initial: { ...initial, distance: 0 }, constants });
    expect(resolved.intents).toHaveLength(75);
    const { normalG: normal, lateralG: lateral, rollRadPerSecond: roll } = helixForces(10);
    for (const [tick, intent] of resolved.intents.entries()) {
        expect(intent, `input ${tick}`).toEqual({ energy, shape: tick >= 20 && tick < 50
            ? { kind: "geometry", radiansPerMeter: [-0.048, 0.064, 0.06] }
            : { kind: "forces", normal, lateral, roll } });
    }
    const solved = solveRide(doc);
    expect(saveRide(doc)).toBe(bytes);
    const contaminated = { ...doc, trajectory: solved.trajectory };
    expect(() => saveRide(contaminated)).toThrow("root.trajectory: unknown member");
});

test("saved handoff rejects malformed bounds, missing prescriptions and foreign fields at open", () => {
    const cases: [string, (doc: ReturnType<typeof fixture>) => unknown][] = [
        ["spans", doc => { doc.spans = []; }],
        ["spans[0].start", doc => Object.assign(doc.spans[0], { start: 1 })],
        ["spans[1].start", doc => Object.assign(doc.spans[1], { start: 21 })],
        ["spans[1].start", doc => Object.assign(doc.spans[1], { start: 19 })],
        ["spans[1].end", doc => Object.assign(doc.spans[1], { end: 20 })],
        ["spans[2].end", doc => Object.assign(doc.spans[2], { end: 74.5 })],
        ["spans[2].end", doc => Object.assign(doc.spans[2], { end: 2 ** 53 })],
        ["spans[1].definition", doc => Object.assign(doc.spans[1], { definition: "body-rates" })],
        ["spans[1].energy", doc => Object.assign(doc.spans[1], { energy: doc.energy })],
        ["spans[1].parameters.rollRadPerSecond", doc => Object.assign(doc.spans[1].parameters, { rollRadPerSecond: 0 })],
        ["spans[1].parameters.rollRadPerMeter", doc => Object.assign(doc.spans[1].parameters, { rollRadPerMeter: undefined })],
        ["spans[0].parameters.normalG", doc => Object.assign(doc.spans[0].parameters, { normalG: "1" })],
        ["spans[2].parameters.lateralG", doc => Object.assign(doc.spans[2].parameters, { lateralG: null })],
        ["root.initial", doc => Object.assign(doc, { initial: undefined })],
        ["root.constants", doc => Object.assign(doc, { constants: undefined })],
        ["root.energy", doc => Object.assign(doc, { energy: undefined })],
        ["energy.accel", doc => Object.assign(doc.energy, { accel: -1 })],
        ["root.samples", doc => Object.assign(doc, { samples: [] })],
    ];
    for (const [field, mutate] of cases) {
        const doc = fixture();
        mutate(doc);
        expect(() => openSavedRide(JSON.stringify(doc)), field).toThrow(field);
    }
    expect(() => openSavedRide(bytes.replace('"rollRadPerSecond": 0.6', '"rollRadPerSecond": 1e400')))
        .toThrow("spans[0].parameters.rollRadPerSecond");
    expect(openSavedRide(JSON.stringify({ ...fixture(), energy: { kind: "free" } })).version).toBe(4);
});

test("saved geometry roll edit owns exactly its inputs and reaches the analytic seam pose", () => {
    const source = fixture();
    const { document, undo } = setSavedSpanParameter(source, 1, "rollRadPerMeter", -0.06);
    const edited = openSavedRide(saveRide(document));
    const baseline = resolveRide(source);
    for (const [tick, input] of resolveRide(edited).intents.entries()) {
        expect(input, `input ${tick}`).toEqual(tick >= 20 && tick < 50
            ? { energy: source.energy, shape: { kind: "geometry", radiansPerMeter: [-0.048, 0.064, -0.06] } }
            : baseline.intents[tick]);
    }
    expect(saveRide(source)).toBe(bytes);
    expect(saveRide(undoSavedSpanParameter(edited, undo))).toBe(bytes);

    const result = solveRide(edited);
    expect(result.refusal).toBeUndefined();
    const output = result.trajectory;
    for (let row = 0; row < output.header.count; row++) {
        expect(tickAt(output, row).omega[2], `row ${row}`).toBeCloseTo(row > 20 && row <= 50 ? -0.6 : 0.6, 6);
    }
    // The first 2 m follow the original helix: orbit radius 8 m, rise 6 m/rad.
    // At the seam, express the edited rotation axis in the world basis and integrate Rodrigues' formula over 3 m.
    const c = Math.cos(0.2), s = Math.sin(0.2);
    const atEntry = ([x, y, z]: Vec3): Vec3 => [x * c + z * s, y, -x * s + z * c];
    const forward = atEntry([0, 0.6, -0.8]);
    const up = atEntry([0.6, 0.64, 0.48]);
    const right = atEntry([0.8, -0.48, -0.36]);
    const axis = right.map((x, i) => -0.48 * x + 0.64 * up[i] - 0.6 * forward[i]);
    const components = ([x, y, z]: Vec3) => {
        const [a, b, c] = axis;
        const dot = a * x + b * y + c * z;
        return { parallel: axis.map(t => t * dot), cross: [b * z - c * y, c * x - a * z, a * y - b * x] };
    };
    const pose = tickAt(output, 50);
    const near = (actual: Vec3, expected: number[]) => {
        expect(Math.hypot(...actual.map((value, i) => value - expected[i]))).toBeLessThan(1e-6);
    };
    for (const [local, world] of [[[0, 0, -1], forward], [[0, 1, 0], up]] as [Vec3, Vec3][]) {
        const { parallel, cross } = components(world);
        near(rotate(pose.rotation, local), world.map((x, i) => parallel[i] +
            (x - parallel[i]) * Math.cos(0.3) + cross[i] * Math.sin(0.3)));
    }
    const entryPosition = [8 * (c - 1), 1.2, -8 * s];
    const { parallel, cross } = components(forward);
    near(pose.position, forward.map((x, i) => entryPosition[i] + 3 * parallel[i] +
        (x - parallel[i]) * 10 * Math.sin(0.3) + cross[i] * 10 * (1 - Math.cos(0.3))));
});

test("saved span inverse is strict and preserves sibling and neighbor edits", () => {
    const source = fixture();
    const { document, undo } = setSavedSpanParameter(source, 1, "rollRadPerMeter", -0.06);
    const sibling = setSavedSpanParameter(document, 1, "yawRadPerMeter", 0.1).document;
    const neighbor = setSavedSpanParameter(sibling, 2, "normalG", -10).document;
    expect(undoSavedSpanParameter(neighbor, undo)).toEqual(setSavedSpanParameter(
        setSavedSpanParameter(source, 1, "yawRadPerMeter", 0.1).document, 2, "normalG", -10).document);
    for (const change of [
        { kind: "set-rate" }, { version: 3 }, { span: 0 }, { span: 3 }, { span: 1.5 }, { definition: "forces" },
        { start: 19 }, { end: 51 }, { parameter: "rollRadPerSecond" }, { value: 0.06 }, { value: "-0.06" },
        { previous: null }, { previous: Infinity }, { extra: 1 },
    ]) expect(() => undoSavedSpanParameter(document, { ...undo, ...change })).toThrow("span receipt:");
    expect(() => undoSavedSpanParameter(source, undo)).toThrow("do not match");
    expect(() => undoSavedSpanParameter(document, Object.create(undo))).toThrow("malformed inverse");
    for (const [span, field, value] of [
        [1, "rollRadPerSecond", 1], [2, "rollRadPerMeter", 1], [1, "constructor", 1], [1, "roll", 1],
        [1, "rollRadPerMeter", NaN], [-1, "normalG", 1], [3, "normalG", 1],
    ] as const) expect(() => setSavedSpanParameter(source, span, field, value)).toThrow("span set");
});

const zero = { pitchRadPerMeter: 0, yawRadPerMeter: 0, rollRadPerMeter: 0 };
for (const speed of [10, 15] as const) {
    test(`saved handoff at ${speed} m/s reproduces every row of both qualified direct streams`, () => {
        for (const [middle, returnNormalG, label] of [
            [HELIX_GEOMETRY, undefined, "helix"],
            [zero, undefined, "zero geometry"],
            [{ ...zero, pitchRadPerMeter: 0.1 }, undefined, "pitch-only"],
            [zero, -10, "refusal"],
        ] as const) {
            const doc = fixture();
            if (speed === 15) {
                doc.initial.speed = speed;
                doc.energy = { kind: "driven", target: speed, accel: 1 };
                Object.assign(doc.spans[0].parameters, helixForces(speed));
                Object.assign(doc.spans[2].parameters, helixForces(speed));
            }
            if (middle !== HELIX_GEOMETRY) Object.assign(doc.spans[1].parameters, middle);
            if (returnNormalG !== undefined) Object.assign(doc.spans[2].parameters, { normalG: returnNormalG });
            const saved = solveRide(openSavedRide(saveRide(doc)));
            // The direct witness is independently checked in geometric-handoff.test.ts.
            const direct = helixHandoff(speed, middle, returnNormalG);
            expect(saved.length, label).toBe(75);
            expect(saved.refusal, label).toEqual(direct.refusal);
            const endTick = returnNormalG === undefined ? 75 : 50;
            if (endTick === 50) expect(saved.refusal).toMatchObject({ tick: 50, lane: "forces", reason: "unsatisfiable" });
            for (const [actual, expected] of [
                [saved.trajectory, direct.trajectory],
                [saved.ride?.trajectory(), direct.ride?.trajectory()],
            ]) {
                if (!actual || !expected) throw new Error(`${label}: expected both streams`);
                expect(actual.header, label).toEqual(expected.header);
                expect(actual.header, label).toMatchObject({ endTick, count: endTick + 1 });
                expect(actual.ticks, label).toEqual(expected.ticks);
            }
        }
    });
}
