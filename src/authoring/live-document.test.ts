import { expect, test } from "bun:test";
import { tickAt } from "../trajectory/trajectory";
import { createTargetTransition, setTargetKey, setTargetShape } from "./commands";
import { openRide, saveRide, solveRide } from "./document";
import { createLiveDocument, type LiveEdit, type LiveSnapshot } from "./live-document";

const straight = await Bun.file(new URL("./straight.ride.json", import.meta.url)).text();

test("two clients conditionally edit and undo one canonical authored history", () => {
    const initial = createTargetTransition(openRide(straight), { start: 30, end: 50 }).document;
    const live = createLiveDocument(initial);
    const a = live.snapshot();
    const b = live.snapshot();
    const observed: LiveSnapshot[] = [];
    const unsubscribe = live.subscribe(snapshot => observed.push(snapshot));
    const destination = { kind: "set-target-destination", start: 30, destination: 7 } as const;
    const shape = { kind: "set-target-shape", start: 30, shape: "cubic", bias: 0.5 } as const;

    expect(a.revision).toBe(b.revision);
    expect(live.edit(a.revision, destination)).toMatchObject({ status: "committed", revision: 1 });
    expect(observed).toEqual([live.snapshot()]);
    const first = saveRide(observed[0].document);
    expect(live.edit(b.revision, shape)).toEqual({ status: "stale", revision: 1 });
    expect(live.undo(b.revision)).toEqual({ status: "stale", revision: 1 });
    expect(live.edit(1, { ...shape, bias: 2 })).toMatchObject({ status: "invalid", revision: 1 });
    expect(live.edit(1, destination)).toEqual({ status: "unchanged", revision: 1 });
    expect(observed).toHaveLength(1);
    const refreshedB = live.snapshot();
    expect(live.edit(refreshedB.revision, shape)).toMatchObject({ status: "committed", revision: 2 });
    expect(observed[1].document).toMatchObject({ targetTransitions: [{ destination: 7, shape: "cubic", bias: 0.5 }] });
    expect(live.undo(observed[1].revision)).toMatchObject({ status: "committed", revision: 3 });
    expect(saveRide(observed[2].document)).toBe(first);
    expect(live.undo(live.snapshot().revision)).toMatchObject({ status: "committed", revision: 4 });
    expect(saveRide(observed[3].document)).toBe(saveRide(initial));
    expect(live.undo(4)).toEqual({ status: "empty", revision: 4 });
    expect(observed.map(snapshot => snapshot.revision)).toEqual([1, 2, 3, 4]);
    unsubscribe();
    live.edit(4, destination);
    expect(observed).toHaveLength(4);
});

test("an unknown key member does not publish, advance revision or consume undo", () => {
    const initial = openRide(straight);
    const live = createLiveDocument(initial);
    const observed: LiveSnapshot[] = [];
    live.subscribe(snapshot => observed.push(snapshot));
    const key = { tick: 25, value: -1, ease: "hold" } as const;
    const edit = { kind: "set-key", span: 0, property: "normal", key } as const;
    expect(live.edit(0, edit)).toMatchObject({ status: "committed", revision: 1 });
    const unknownKey = { ...key, value: 2, easing: "linear" };
    expect(live.edit(1, { ...edit, key: unknownKey })).toMatchObject({ status: "invalid", revision: 1 });
    expect(observed).toHaveLength(1);
    expect(live.snapshot()).toEqual(observed[0]);
    expect(live.undo(1)).toMatchObject({ status: "committed", revision: 2 });
    expect(saveRide(observed[1].document)).toBe(saveRide(initial));
    expect(live.undo(2)).toEqual({ status: "empty", revision: 2 });
});

test.each([false, true])("a tick getter is rejected without changing live state (unknown member: %s)", extra => {
    const initial = openRide(straight);
    initial.spans[0].normal.push({ tick: 25, value: 2, ease: "hold" }, { tick: 40, value: 3, ease: "hold" });
    const live = createLiveDocument(initial);
    const observed: LiveSnapshot[] = [];
    live.subscribe(snapshot => observed.push(snapshot));
    const edit = { kind: "set-key", span: 0, property: "normal",
        key: JSON.parse('{"tick":25,"value":4,"ease":"linear"}') } as const;
    expect(live.edit(0, edit)).toMatchObject({ status: "committed", revision: 1 });
    expect(observed.map(snapshot => snapshot.document.spans[0].normal)).toEqual([[
        initial.spans[0].normal[0], { tick: 25, value: 4, ease: "linear" }, initial.spans[0].normal[2],
    ]]);
    const before = live.snapshot();
    let reads = 0;
    const key = {
        get tick() { reads++; Reflect.deleteProperty(this, "easing"); return 25; },
        value: 5,
        ease: "hold" as const,
        ...(extra ? { easing: "linear" } : {}),
    };
    expect(live.edit(1, { ...edit, key })).toMatchObject({ status: "invalid", revision: 1 });
    expect(reads).toBe(0);
    expect(Object.hasOwn(key, "easing")).toBe(extra);
    expect(live.snapshot()).toEqual(before);
    expect(observed).toEqual([before]);
    expect(live.undo(1)).toMatchObject({ status: "committed", revision: 2 });
    expect(observed.map(snapshot => snapshot.revision)).toEqual([1, 2]);
    expect(saveRide(observed[1].document)).toBe(saveRide(initial));
    expect(live.undo(2)).toEqual({ status: "empty", revision: 2 });
});

test("physical refusal commits independently of solving; shared undo recovers the straight", () => {
    const live = createLiveDocument(openRide(straight));
    const observed: LiveSnapshot[] = [];
    live.subscribe(snapshot => observed.push(snapshot));
    expect(live.edit(0, { kind: "set-key", span: 0, property: "normal",
        key: { tick: 25, value: -1, ease: "hold" } })).toMatchObject({ status: "committed", revision: 1 });
    const refused = solveRide(observed[0].document);
    expect(observed[0].document.spans[0].end).toBe(100);
    expect(refused.refusal).toMatchObject({ tick: 25, reason: "unsatisfiable" });
    expect(refused.trajectory.header.endTick).toBe(25);
    expect(tickAt(refused.trajectory, 25).position[2]).toBeCloseTo(-1.5, 5);

    expect(live.undo(observed[0].revision)).toMatchObject({ status: "committed", revision: 2 });
    expect(saveRide(observed[1].document)).toBe(saveRide(openRide(straight)));
    const recovered = solveRide(observed[1].document);
    expect(recovered.refusal).toBeUndefined();
    expect(recovered.trajectory.header).toMatchObject({ endReason: "complete", endTick: 100 });
    expect(tickAt(recovered.trajectory, 100).position[2]).toBeCloseTo(-6, 5);
});

test("opening detaches custom target keys even when their array overrides map", () => {
    const created = createTargetTransition(openRide(straight), { start: 30, end: 50 }).document;
    const custom = setTargetShape(created, { start: 30, shape: "custom" }).document;
    const initial = setTargetKey(custom, { start: 30, tick: 40, value: 7 }).document;
    if (initial.version !== 2) throw new Error("expected v2");
    const keys = initial.targetTransitions[0].keys!;
    Object.defineProperty(keys, "map", { value: () => keys });
    const live = createLiveDocument(initial);
    keys[0].value = 99;
    expect(live.snapshot().document).toMatchObject({ targetTransitions: [{ keys: [{ value: 7 }] }] });
});

test("inputs, snapshots and observers cannot mutate the shared document or interrupt publication", () => {
    const initial = openRide(straight);
    const canonical = saveRide(initial);
    const live = createLiveDocument(initial);
    initial.spans[0].normal[0].value = 99;
    const read = live.snapshot();
    read.document.spans[0].normal[0].value = 88;
    expect(saveRide(live.snapshot().document)).toBe(canonical);

    const edit: LiveEdit = { kind: "set-key", span: 0, property: "normal", key: { tick: 25, value: -1, ease: "hold" } };
    const failure = new Error("observer failed");
    const stop = live.subscribe(snapshot => {
        snapshot.document.spans[0].normal[1].value = 77;
        expect(live.undo(snapshot.revision)).toEqual({ status: "busy", revision: 1 });
        throw failure;
    });
    const observed: LiveSnapshot[] = [];
    live.subscribe(snapshot => observed.push(snapshot));
    expect(live.edit(0, edit)).toEqual({ status: "committed", revision: 1, observerErrors: [failure] });
    edit.key.value = 66;
    expect(observed[0].document.spans[0].normal[1].value).toBe(-1);
    expect(live.snapshot()).toEqual(observed[0]);
    stop();
    live.undo(1);
    expect(saveRide(live.snapshot().document)).toBe(canonical);
});
