import { expect, test } from "bun:test";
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
