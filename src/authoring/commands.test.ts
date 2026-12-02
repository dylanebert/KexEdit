import { expect, test } from "bun:test";
import { tickAt } from "../trajectory/trajectory";
import { createTargetTransition, setKey, setTargetDestination, undoCreateTargetTransition, undoSetKey,
    undoSetTargetDestination } from "./commands";
import { openRide, resolveRide, saveRide, solveRide, targetAt } from "./document";

const text = await Bun.file(new URL("./straight.ride.json", import.meta.url)).text();

test("set-key inserts in tick order and undo removes only the insertion", () => {
    const source = openRide(text);
    const { document, undo } = setKey(source, { span: 0, property: "normal",
        key: { tick: 25, value: -1, ease: "hold" } });
    expect(saveRide(source)).toBe(text);
    expect(document.spans[0].normal).toEqual([
        { tick: 0, value: 1, ease: "hold" }, { tick: 25, value: -1, ease: "hold" },
    ]);
    const other = setKey(document, { span: 0, property: "normal",
        key: { tick: 10, value: 2, ease: "linear" } });
    expect(other.document.spans[0].normal.map(key => key.tick)).toEqual([0, 10, 25]);
    expect(undoSetKey(other.document, undo).spans[0].normal).toEqual([
        { tick: 0, value: 1, ease: "hold" }, { tick: 10, value: 2, ease: "linear" },
    ]);
    expect(saveRide(undoSetKey(document, undo))).toBe(text);
});

test("replacement and undo address distinct end and start keys at a shared boundary", () => {
    const source = openRide(text);
    const next = openRide(text).spans[0];
    next.start = 50;
    for (const keys of [next.normal, next.lateral, next.roll, next.target, next.accel]) keys[0].tick = 50;
    source.spans[0].end = 50;
    source.spans[0].normal.push({ tick: 50, value: 3, ease: "linear" });
    source.spans.push(next);
    const before = saveRide(source);
    const edit = setKey(source, { span: 0, property: "normal", key: { tick: 50, value: 4, ease: "hold" } });
    const across = setKey(edit.document, { span: 1, property: "normal", key: { tick: 50, value: 5, ease: "hold" } });
    expect(saveRide(source)).toBe(before);
    expect(across.document.spans.map(span => span.normal.at(-1)?.value)).toEqual([4, 5]);
    const restored = undoSetKey(across.document, edit.undo);
    expect(restored.spans[0]).toEqual(source.spans[0]);
    expect(restored.spans[1]).toEqual(across.document.spans[1]);
    expect(saveRide(undoSetKey(restored, across.undo))).toBe(before);
});

test("set-key rejects a nonexistent span, a tick outside the span, and an invalid property value", () => {
    const source = openRide(text);
    const key = { tick: 25, value: -1, ease: "hold" } as const;
    expect(() => setKey(source, { span: 1, property: "normal", key })).toThrow("span");
    expect(() => setKey(source, { span: 0, property: "normal", key: { ...key, tick: 101 } })).toThrow("tick");
    expect(() => setKey(source, { span: 0, property: "accel", key })).toThrow("value");
});

const keyAt = (property: "target" | "accel" | "normal", tick: number, value: number, ease: "hold" | "linear" = "hold") =>
    ({ span: 0, property, key: { tick, value, ease } });

function straightWithAcceleration() {
    return setKey(openRide(text), keyAt("accel", 0, 4)).document;
}

function distanceAtEnd(document: ReturnType<typeof openRide>) {
    const { trajectory } = solveRide(document);
    expect(trajectory.header).toMatchObject({ endTick: 100, endReason: "complete" });
    return tickAt(trajectory, 100).distance;
}

test("target transition keeps its destination and bounds when the incoming target changes", () => {
    const source = straightWithAcceleration();
    const original = saveRide(source);
    const created = createTargetTransition(source, { start: 25, end: 50 });
    expect(created.document).toMatchObject({ version: 2, targetTransitions: [{ start: 25, end: 50, destination: 6 }] });
    expect(created.document.spans).toEqual(source.spans);
    expect(saveRide(source)).toBe(original);
    expect(distanceAtEnd(created.document)).toBeCloseTo(6, 4);
    const edited = setTargetDestination(created.document, { start: 25, destination: 7 });
    expect(distanceAtEnd(edited.document)).toBeCloseTo(6.615, 4);
    expect(targetAt(created.document, 50)).toBe(6);

    const upstream = setKey(edited.document, keyAt("target", 0, 6.4)).document;
    expect(upstream).toMatchObject({ targetTransitions: [{ start: 25, end: 50, destination: 7 }] });
    const { intents } = resolveRide(upstream);
    expect(intents[25].energy).toEqual({ kind: "driven", target: 6.4, accel: 4 });
    expect(intents[49].energy).toEqual({ kind: "driven", target: expect.closeTo(6.976, 10), accel: 4 });
    for (const { energy } of intents.slice(50)) expect(energy).toEqual({ kind: "driven", target: 7, accel: 4 });
    expect(distanceAtEnd(upstream)).toBeCloseTo(6.749, 4);
    const nextKey = setKey(upstream, keyAt("target", 65, 8)).document;
    expect(targetAt(nextKey, 64)).toBe(7);
    expect(targetAt(nextKey, 65)).toBe(8);

    const restored = undoSetTargetDestination(nextKey, edited.undo);
    expect(targetAt(restored, 25)).toBe(6.4);
    expect(targetAt(restored, 50)).toBe(6);
    expect(targetAt(restored, 65)).toBe(8);
    const removed = undoCreateTargetTransition(restored, created.undo);
    expect(removed.version).toBe(1);
    expect(removed.spans).toEqual(nextKey.spans);
    expect(targetAt(removed, 50)).toBe(6.4);
    expect(saveRide(undoCreateTargetTransition(created.document, created.undo))).toBe(original);
});

test("creation samples prescribed target rather than solved speed or a physical refusal", () => {
    const source = setKey(straightWithAcceleration(), keyAt("target", 0, 6.4)).document;
    expect(tickAt(solveRide(source).trajectory, 5).speed).toBeCloseTo(6.2, 4);
    const bounds = { start: 5, end: 10 };
    expect(createTargetTransition(source, bounds).document).toMatchObject({ targetTransitions: [{ ...bounds, destination: 6.4 }] });
    const impossible = setKey(source, keyAt("normal", 0, -1)).document;
    const document = openRide(saveRide(createTargetTransition(impossible, bounds).document));
    expect(solveRide(document).refusal).toMatchObject({ tick: 0, reason: "unsatisfiable" });
});

test("creation and later commands reject competing owners, including newly activated legacy ramps", () => {
    const source = openRide(text);
    const bounds = { start: 25, end: 50 };
    for (const tick of [25, 40, 50]) {
        expect(() => createTargetTransition(setKey(source, keyAt("target", tick, 8)).document, bounds))
            .toThrow("conflicts with a target key");
    }
    const dangling = setKey(source, keyAt("target", 0, 6.1, "linear")).document;
    const { document } = createTargetTransition(dangling, bounds);
    expect(document.spans).toEqual(dangling.spans);
    expect(targetAt(document, 3)).toBe(6.1);
    for (const tick of [25, 40, 50]) {
        expect(() => setKey(document, keyAt("target", tick, 8))).toThrow("conflicts with a target key");
    }
    const ramp = keyAt("target", 75, 8);
    expect(() => createTargetTransition(setKey(dangling, ramp).document, bounds)).toThrow("target interpolation");
    expect(() => setKey(document, ramp)).toThrow("target interpolation");
    const held = setKey(setKey(dangling, ramp).document, keyAt("target", 0, 6.1));
    const afterHold = createTargetTransition(held.document, bounds).document;
    expect(() => undoSetKey(afterHold, held.undo)).toThrow("target interpolation");
    expect(() => createTargetTransition(document, { start: 35, end: 70 })).toThrow("cannot share ticks");
    expect(() => createTargetTransition(document, { start: 50, end: 70 })).toThrow("cannot share ticks");
    expect(() => createTargetTransition(source, { start: 0, end: 10 })).toThrow("inside one span");
    expect(() => createTargetTransition(source, { start: 25, end: 100 })).toThrow("inside one span");
    expect(() => setTargetDestination(document, { start: 26, destination: 7 })).toThrow("existing transition");
});

test("a span start ends the preceding destination hold", () => {
    const source = openRide(text);
    source.spans[0].end = 75;
    const next = openRide(text).spans[0];
    next.start = 75;
    for (const keys of [next.normal, next.lateral, next.roll, next.target, next.accel]) keys[0].tick = 75;
    source.spans.push(next);
    const created = createTargetTransition(source, { start: 25, end: 50 });
    const { document } = setTargetDestination(created.document, { start: 25, destination: 7 });
    expect(targetAt(document, 74)).toBe(7);
    expect(targetAt(document, 75)).toBe(6);
    expect(() => createTargetTransition(source, { start: 50, end: 80 })).toThrow("inside one span");
});

test("a later transition takes its incoming target from the previous hold, which undo may change", () => {
    const source = openRide(text);
    const first = createTargetTransition(source, { start: 25, end: 50 });
    const edited = setTargetDestination(first.document, { start: 25, destination: 7 });
    const second = createTargetTransition(edited.document, { start: 75, end: 90 }).document;
    expect(second).toMatchObject({ targetTransitions: [
        { start: 25, end: 50, destination: 7 }, { start: 75, end: 90, destination: 7 },
    ] });
    expect(() => undoCreateTargetTransition(second, first.undo)).toThrow("do not match");
    const removed = undoCreateTargetTransition(undoSetTargetDestination(second, edited.undo), first.undo);
    expect(removed).toMatchObject({ version: 2, targetTransitions: [{ start: 75, end: 90, destination: 7 }] });
    expect(targetAt(removed, 75)).toBe(6);
    expect(targetAt(removed, 90)).toBe(7);
});
