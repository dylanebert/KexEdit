import { expect, test } from "bun:test";
import { createForceDrivenRide, createTargetTransition, setKey, undoTargetTransition } from "./commands";
import { openRide, rollAt, saveRide, validateRide } from "./document";
import { editRollTransition, inspectRollTransition, undoRollTransition } from "./roll-transition";

const legacy = createForceDrivenRide({ duration: 100,
    initial: { position: [1, 2, 3], rotation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2], speed: 6 },
    constants: { g: 9.81, heartToCom: 0, mass: 500, friction: 0, drag: 0 },
    parameters: { normal: 0, lateral: 0, roll: 0, target: 6, accel: 1 },
});
const key = (source: typeof legacy, tick: number, value: number, ease: "hold" | "linear" = "hold") =>
    setKey(source, { span: 0, property: "roll", key: { tick, value, ease } }).document;
const reopen = (source: typeof legacy) => openRide(saveRide(source));

test("strict additive v2 and legacy target inverses preserve other content", () => {
    const target = createTargetTransition(legacy, { start: 20, end: 40 });
    const oldBytes = saveRide(target.document);
    const roll = editRollTransition(reopen(target.document), { action: "create", start: 20, end: 40 });
    const both = reopen(roll.document);
    expect(saveRide(both)).toBe(saveRide(roll.document));
    expect(saveRide(undoRollTransition(both, roll.undo))).toBe(oldBytes);
    expect(undoTargetTransition(both, target.undo)).toMatchObject({ version: 2, targetTransitions: [], rollTransitions: [roll.undo.after] });
    const firstRoll = editRollTransition(legacy, { action: "create", start: 20, end: 40 });
    expect(saveRide(undoRollTransition(reopen(firstRoll.document), firstRoll.undo))).toBe(saveRide(legacy));
    const laterTarget = createTargetTransition(firstRoll.document, { start: 20, end: 40 });
    expect(undoRollTransition(reopen(laterTarget.document), firstRoll.undo)).toEqual(target.document);
    for (const extra of [{ bias: 0 }, { shape: "linear" }, { destination: Infinity }, { start: 20.5 }, { keys: [] }]) {
        expect(() => validateRide({ ...both, rollTransitions: [{ ...roll.undo.after, ...extra }] })).toThrow("rollTransitions[0]");
    }
    expect(() => validateRide({ ...legacy, rollTransitions: [] })).toThrow("unknown member");
});

test("no-op roll set, move and edge resize receipts survive reopen", () => {
    const source = editRollTransition(legacy, { action: "create", start: 20, end: 40 }).document;
    for (const edit of [
        { action: "set", start: 20, destination: 0 },
        { action: "move", start: 20, newStart: 20 },
        { action: "resize", start: 20, edge: "start", tick: 20 },
        { action: "resize", start: 20, edge: "end", tick: 40 },
    ] as const) {
        const { document, undo } = editRollTransition(source, edit);
        expect(saveRide(document)).toBe(saveRide(source));
        expect(saveRide(undoRollTransition(reopen(document), JSON.parse(JSON.stringify(undo))))).toBe(saveRide(source));
    }
});

test("roll edits inherit the current input and reject only same-lane conflicts", () => {
    const source = key(legacy, 80, 0);
    const created = editRollTransition(source, { action: "create", start: 20, end: 40 });
    const upstream = key(created.document, 0, 1);
    expect([rollAt(upstream, 20), rollAt(upstream, 40)]).toEqual([1, 0]);
    expect(() => key(created.document, 40, 1)).toThrow("conflicts with a roll key");
    expect(() => key(created.document, 0, 1, "linear")).toThrow("conflicts with roll interpolation");
    expect(() => editRollTransition(created.document, { action: "create", start: 40, end: 60 })).toThrow("cannot share ticks");
    expect(() => editRollTransition(created.document, { action: "resize", start: 20, edge: "end", tick: 100 })).toThrow("inside one span");
    const updated = editRollTransition(upstream, { action: "set", start: 20, destination: 2 });
    expect(() => undoRollTransition(updated.document, created.undo)).toThrow("do not match");
    const moved = editRollTransition(updated.document, { action: "move", start: 20, newStart: 30 });
    const resized = editRollTransition(moved.document, { action: "resize", start: 30, edge: "end", tick: 60 });
    expect([30, 45, 60, 79, 80].map(tick => rollAt(resized.document, tick))).toEqual([1, 1.5, 2, 2, 0]);
    expect(undoRollTransition(reopen(resized.document), resized.undo)).toEqual(moved.document);
    expect(undoRollTransition(reopen(key(resized.document, 0, -1)), resized.undo)).toEqual(key(moved.document, 0, -1));
    const chained = editRollTransition(updated.document, { action: "create", start: 50, end: 60 });
    expect(chained.undo.after?.destination).toBe(2);
    expect(rollAt(chained.document, 55)).toBe(2);
    expect(inspectRollTransition(chained.document, 20)).toMatchObject({ tick: 20, rollRadPerSecond: 1 });
    expect(inspectRollTransition(chained.document, 20, 40)).toMatchObject({ tick: 40, rollRadPerSecond: 2 });
    for (const tick of [19, 20.5, 55, Number.MAX_SAFE_INTEGER + 1]) {
        expect(() => inspectRollTransition(chained.document, 20, tick)).toThrow("roll inspection tick: expected an integer in [20, 40]");
    }
    const deleted = editRollTransition(resized.document, { action: "delete", start: 30 });
    expect(undoRollTransition(reopen(deleted.document), deleted.undo)).toEqual(resized.document);
    expect(() => undoRollTransition(key(deleted.document, 44, 1), deleted.undo)).toThrow("conflicts with a roll key");
});
