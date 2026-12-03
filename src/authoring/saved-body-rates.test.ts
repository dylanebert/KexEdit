import { expect, test } from "bun:test";
import type { Intent } from "../trajectory/policies";
import { evaluateRide } from "../trajectory/ride";
import { tickAt } from "../trajectory/trajectory";
import { replaceSavedEnergy, setSavedRate, undoSavedEnergy, undoSavedRate } from "./commands";
import { type BodyRateDocument, openSavedRide, saveRide, solveRide } from "./document";

const bytes = await Bun.file(new URL("./body-rates.ride.json", import.meta.url)).text();
const driven = read(bytes);

function read(text: string): BodyRateDocument {
    const doc = openSavedRide(text);
    if (doc.version !== 3) throw new Error("expected a body-rates document");
    return doc;
}

function checkDirectParity(document: BodyRateDocument, intent: Intent) {
    const reopened = read(saveRide(document));
    const result = solveRide(reopened);
    const direct = evaluateRide({
        initial: { ...document.initial, distance: 0 }, constants: document.constants, rate: 100,
        length: 100, intents: Array.from({ length: 100 }, () => intent),
    });
    expect(result.length).toBe(100);
    expect(result.refusal).toEqual(direct.refusal);
    expect(result.trajectory).toEqual(direct.trajectory);
    return result;
}

test("v3 canonicalizes members and rejects fields from other arms or derived artifacts", () => {
    const reordered = JSON.stringify(JSON.parse(bytes), (_, value) =>
        value && typeof value === "object" && !Array.isArray(value)
            ? Object.fromEntries(Object.entries(value).reverse()) : value);
    expect(saveRide(read(reordered))).toBe(bytes);
    expect(saveRide(driven)).toBe(bytes);
    const { span, energy } = driven;
    for (const [input, field] of [
        [{ ...driven, version: 1 }, "root.span"],
        [{ ...driven, version: 2, targetTransitions: [] }, "root.span"],
        [{ ...driven, spans: [span] }, "root.spans"],
        [{ ...driven, targetTransitions: [] }, "root.targetTransitions"],
        [{ ...driven, initial: null }, "initial"],
        [{ ...driven, span: { ...span, definition: "forces" } }, "span.definition"],
        [{ ...driven, span: { ...span, start: 1 } }, "span.start"],
        [{ ...driven, span: { ...span, end: 0 } }, "span.end"],
        [{ ...driven, span: { ...span, end: 2.5 } }, "span.end"],
        [{ ...driven, span: { ...span, parameters: { ...span.parameters, rollRadPerSecond: undefined } } }, "rollRadPerSecond"],
        [{ ...driven, span: { ...span, parameters: { ...span.parameters, keys: [] } } }, "span.parameters.keys"],
        [{ ...driven, energy: { ...energy, accel: -1 } }, "energy.accel"],
        [{ ...driven, energy: { kind: "free", target: 6 } }, "energy.target"],
        [{ ...driven, energy: { kind: "other" } }, "energy.kind"],
    ] as const) {
        expect(() => openSavedRide(JSON.stringify(input))).toThrow(field);
    }
    expect(() => openSavedRide(bytes.replace('"rollRadPerSecond": 1', '"rollRadPerSecond": 1e400')))
        .toThrow("rollRadPerSecond");
});

test("saved rate commands copy the addressed component and verify the inverse", () => {
    const { document, undo } = setSavedRate(driven, 0, "roll", -3);
    expect(saveRide(driven)).toBe(bytes);
    expect(document.span.parameters.rollRadPerSecond).toBe(-3);
    const unrelated = setSavedRate(document, 0, "pitch", 2).document;
    expect(undoSavedRate(unrelated, undo)).toEqual(setSavedRate(driven, 0, "pitch", 2).document);
    expect(saveRide(undoSavedRate(document, undo))).toBe(bytes);
    expect(() => undoSavedRate(driven, undo)).toThrow("do not match");
    expect(() => undoSavedRate({ ...document, span: { ...document.span, end: 99 } }, undo)).toThrow("do not match");
    for (const invalid of [
        { version: 2 }, { definition: "forces" }, { span: 1 }, { start: 1 }, { end: 1.5 },
        { component: "constructor" }, { value: "-3" }, { previous: Infinity }, { extra: 0 },
    ]) expect(() => undoSavedRate(document, { ...undo, ...invalid })).toThrow("malformed inverse");
    expect(() => undoSavedRate(document, { ...undo, get previous() { throw new Error("accessor ran"); } }))
        .toThrow("malformed inverse");
});

test("saved energy commands validate both prescriptions and restore energy alone", () => {
    const { document: free, undo } = replaceSavedEnergy(driven, { kind: "free" });
    expect(free).toEqual({ ...driven, energy: { kind: "free" } });
    expect(saveRide(undoSavedEnergy(free, undo))).toBe(bytes);
    const unrelated = setSavedRate(free, 0, "pitch", 2).document;
    expect(undoSavedEnergy(unrelated, undo)).toEqual({ ...unrelated, energy: driven.energy });
    const signed = { kind: "driven" as const, target: -3, accel: 0 };
    const replacement = replaceSavedEnergy(free, signed);
    expect(replacement.document.energy).toEqual(signed);
    expect(undoSavedEnergy(replacement.document, replacement.undo)).toEqual(free);
    for (const invalid of [
        { kind: "free", target: 0 }, { kind: "driven", target: 0 }, { kind: "driven", target: Infinity, accel: 1 },
        { kind: "driven", target: 0, accel: -1 }, { kind: "driven", target: 0, accel: Infinity },
    ]) {
        expect(() => replaceSavedEnergy(free, invalid)).toThrow("energy");
        expect(() => undoSavedEnergy(free, { ...undo, before: invalid })).toThrow("malformed inverse");
        expect(() => undoSavedEnergy(free, { ...undo, after: invalid })).toThrow("malformed inverse");
    }
    for (const invalid of [{ version: 1 }, { definition: "forces" }, { start: 1 }, { end: 0 }, { extra: 1 },
        { before: { get kind() { throw new Error("accessor ran"); } } }]) {
        expect(() => undoSavedEnergy(free, { ...undo, ...invalid })).toThrow("malformed inverse");
    }
    expect(() => undoSavedEnergy(free, { ...undo, end: 99 })).toThrow("do not match");
    expect(() => undoSavedEnergy(driven, undo)).toThrow("do not match");
    for (const energy of [{ ...signed, target: -4 }, { ...signed, accel: 1 }] as const)
        expect(() => undoSavedEnergy({ ...replacement.document, energy }, replacement.undo)).toThrow("do not match");
});

test("saved driven rates complete the off-grid ramp with analytic distance and roll", () => {
    const { trajectory, refusal } = checkDirectParity(driven, {
        shape: { kind: "rates", omega: [0, 0, 1] }, energy: { kind: "driven", target: 7.125, accel: 2 },
    });
    expect(refusal).toBeUndefined();
    expect(trajectory.header).toMatchObject({ endTick: 100, count: 101, endReason: "complete" });
    expect(tickAt(trajectory, 56).speed).toBeCloseTo(7.12, 6);
    expect(tickAt(trajectory, 57).speed).toBe(7.125);
    const end = tickAt(trajectory, 100);
    expect(end.speed).toBe(7.125);
    // 56 full ramp steps, one step from 7.12 to the target, then 43 cruise steps.
    const distance = 0.56 * (6 + 7.12) / 2 + 0.01 * (7.12 + 7.125) / 2 + 0.43 * 7.125;
    expect(end.distance).toBeCloseTo(distance, 6);
    expect(end.position[2]).toBeCloseTo(3 - distance, 6);
    // Initial +π/2 about +Z, followed by 1 rad about local -Z.
    const halfAngle = Math.PI / 4 - 0.5;
    expect(end.rotation[0]).toBe(0);
    expect(end.rotation[1]).toBe(0);
    expect(end.rotation[2]).toBeCloseTo(Math.sin(halfAngle), 6);
    expect(end.rotation[3]).toBeCloseTo(Math.cos(halfAngle), 6);
});

test("saved rates use local +X, +Y and -Z in parameter order", () => {
    const parameters = { pitchRadPerSecond: 1, yawRadPerSecond: -2, rollRadPerSecond: 3 };
    const { trajectory } = checkDirectParity({ ...driven, span: { ...driven.span, parameters } }, {
        shape: { kind: "rates", omega: [1, -2, 3] }, energy: { kind: "driven", target: 7.125, accel: 2 },
    });
    // Compose the initial +π/2 about Z with one second about (1, -2, -3).
    const k = Math.sin(Math.sqrt(14) / 2) / Math.sqrt(14);
    const w = Math.cos(Math.sqrt(14) / 2);
    const expected = [3 * k, -k, w - 3 * k, w + 3 * k].map(component => Math.SQRT1_2 * component);
    const { rotation } = tickAt(trajectory, 100);
    expect(Math.hypot(...rotation.map((component, i) => component - expected[i]))).toBeLessThan(1e-6);
});

test("saved free rates retain only the last good banked prefix", () => {
    const { trajectory, refusal } = checkDirectParity({ ...driven, initial: { ...driven.initial, speed: 0.125 },
        span: { ...driven.span, parameters: { ...driven.span.parameters, rollRadPerSecond: 0 } }, energy: { kind: "free" },
    }, { shape: { kind: "rates", omega: [0, 0, 0] }, energy: { kind: "free" } });
    expect(refusal).toMatchObject({ tick: 12, lane: "energy", reason: "stalled" });
    // Level, banked travel loses µg = 1 m/s²; zero would occur between ticks 12 and 13.
    expect(trajectory.header).toMatchObject({ endTick: 12, count: 13, endReason: "stalled" });
    const end = tickAt(trajectory, 12);
    expect(end.speed).toBeCloseTo(0.005, 7);
    expect(end.distance).toBeCloseTo(0.125 * 0.12 - 0.5 * 0.12 ** 2, 8);
    expect(tickAt(trajectory, 0).rotation).toEqual(end.rotation);
});
