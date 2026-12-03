import { expect, test } from "bun:test";
import { openRide, rollAt, saveRide, targetAt, validateRide } from "./document";
import { commitRetime, previewRetime, type RetimeAddress, undoRetime } from "./retime";

const source = openRide(await Bun.file(new URL("./retime.ride.json", import.meta.url)).text());
if (source.version !== 2) throw new Error("expected a v2 fixture");
const selected: RetimeAddress[] = [{ lane: "target", start: 34 }, { lane: "target", start: 52 }, { lane: "roll", start: 38 }];

test("retime translates exactly the named records into jointly vacated space", () => {
    expect(() => previewRetime(source, 12, selected.slice(0, 1))).toThrow("cannot share ticks");
    expect(() => previewRetime(source, 11, selected)).toThrow("conflicts with a roll key");
    const plan = previewRetime(source, 12, selected);
    expect(plan.changes).toEqual([
        { lane: "target", before: { transition: source.targetTransitions[0], pins: [{ tick: 38, value: 7.2 }] },
            after: { transition: { ...source.targetTransitions[0], start: 46, end: 56 }, pins: [{ tick: 50, value: 7.2 }] } },
        { lane: "target", before: { transition: source.targetTransitions[1], pins: [] },
            after: { transition: { start: 64, end: 72, destination: 7.8 }, pins: [] } },
        { lane: "roll", before: { transition: source.rollTransitions![0], pins: [] },
            after: { transition: { start: 50, end: 60, destination: 0.5, shape: "cubic" }, pins: [] } },
    ]);
    const { document, undo } = commitRetime(source, plan);
    if (document.version !== 2) throw new Error("expected a v2 result");
    expect(document.spans).toEqual(source.spans);
    expect(document.targetTransitions[2]).toEqual(source.targetTransitions[2]);
    expect(targetAt(document, 50)).toBe(7.2);
    expect(rollAt(document, 50)).toBe(0.25);
    const reopened = openRide(saveRide(document));
    expect(previewRetime(reopened, -12, [{ lane: "target", start: 46 }, { lane: "target", start: 64 }, { lane: "roll", start: 50 }]).changes
        .map(change => change.after)).toEqual(plan.changes.map(change => change.before));
    expect(saveRide(undoRetime(reopened, undo))).toBe(saveRide(source));
});

test("retime refuses stale, malformed and blocked operations without changing any source", () => {
    const original = saveRide(source);
    const plan = previewRetime(source, 12, selected);
    const { document, undo } = commitRetime(source, plan);
    if (document.version !== 2) throw new Error("expected a v2 result");
    const edited = structuredClone(document);
    edited.spans[0].normal[1].value = 0.9;
    edited.targetTransitions[2].destination = 10;
    const restored = undoRetime(edited, undo);
    expect(restored).toEqual({ ...source, spans: edited.spans, targetTransitions: [...source.targetTransitions.slice(0, 2), edited.targetTransitions[2]] });
    expect(() => commitRetime(edited, plan)).toThrow("stale plan");
    edited.spans[0].target.splice(2, 0, { tick: 40, value: 7, ease: "hold" });
    expect(() => undoRetime(validateRide(edited), undo)).toThrow("conflicts with a target key");
    const changed = structuredClone(document);
    changed.targetTransitions[0].keys![0].value = 7.3;
    expect(() => undoRetime(changed, undo)).toThrow("mismatched target:46");
    for (const bad of [0, Number.MAX_SAFE_INTEGER, -35, 1.1]) {
        expect(() => previewRetime(source, bad, selected)).toThrow();
    }
    expect(() => previewRetime(source, 12, [])).toThrow("select at least one");
    expect(() => previewRetime(source, 12, [...selected, selected[0]])).toThrow("duplicate");
    for (const alter of [
        (changes: typeof plan.changes) => { changes[0].after.transition.end++; },
        (changes: typeof plan.changes) => { changes[1].after.transition.shape = "linear"; },
        (changes: typeof plan.changes) => { changes[0].before.transition.keys![0].value++; },
        (changes: typeof plan.changes) => { changes[0].after.pins[0].tick++; },
    ]) {
        const bad = structuredClone(plan);
        alter(bad.changes);
        expect(() => commitRetime(source, bad)).toThrow("uniform translation");
        expect(() => undoRetime(document, { ...undo, changes: bad.changes })).toThrow("uniform translation");
    }
    const forged = structuredClone(plan);
    forged.changes[1].before.transition.destination++;
    forged.changes[1].after.transition.destination++;
    expect(() => commitRetime(source, forged)).toThrow("mismatched target:52");
    expect(() => undoRetime(document, { ...undo, changes: forged.changes })).toThrow("mismatched target:64");
    const duplicates = [...plan.changes, plan.changes[0]];
    expect(() => commitRetime(source, { ...plan, changes: duplicates })).toThrow("duplicate");
    expect(() => undoRetime(document, { ...undo, changes: duplicates })).toThrow("duplicate");
    expect(saveRide(source)).toBe(original);
});
