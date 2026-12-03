import { expect, test } from "bun:test";
import { tickAt } from "../trajectory/trajectory";
import { createForceDrivenRide, createTargetTransition, deleteTargetTransition, inspectTargetTransition, moveTargetTransition, resizeTargetTransition, setKey,
    setSavedKey, setTargetDestination, setTargetKey, setTargetShape, undoCreateTargetTransition, undoSavedKey, undoSetKey,
    undoSetTargetDestination,
    undoTargetTransition } from "./commands";
import { openRide, resolveRide, saveRide, solveRide, targetAt, validateRide } from "./document";

test("create force/driven validates the authored duration and initial state", () => {
    const input = {
        duration: 12,
        initial: { position: [1, 2, 3], rotation: [0, 0, 0, 1], speed: 4 } as const,
        constants: { g: 9.81, heartToCom: 0.5, mass: 500, friction: 0.1, drag: 0.2 },
        parameters: { normal: 1, lateral: 2, roll: 3, target: 7, accel: 8 },
    };
    const created = createForceDrivenRide(input);
    expect(created).toMatchObject({ version: 1, initial: input.initial, constants: input.constants,
        spans: [{ start: 0, end: 12, target: [{ tick: 0, value: 7, ease: "hold" }] }],
    });
    expect(() => createForceDrivenRide({ ...input, duration: 0 })).toThrow("expected end after start");
    expect(() => createForceDrivenRide({ ...input, duration: 1.5 })).toThrow("expected a nonnegative safe integer tick");
    expect(() => createForceDrivenRide({ ...input, initial: { ...input.initial, rotation: [0, 0, 0, 0] } }))
        .toThrow("expected a unit quaternion");
});

test("biased easing survives local edits and their serialized inverses", () => {
    const created = createTargetTransition(openRide(text), { start: 20, end: 24 });
    const biased = setTargetShape(created.document, { start: 20, shape: "cubic", bias: 0.375 });
    const bytes = saveRide(biased.document);
    const source = openRide(bytes);
    expect(() => undoTargetTransition(source, created.undo)).toThrow("do not match");
    for (const edit of [
        setTargetDestination(source, { start: 20, destination: 5 }),
        moveTargetTransition(source, { start: 20, newStart: 30 }),
        resizeTargetTransition(source, { start: 20, edge: "left", tick: 18 }),
        resizeTargetTransition(source, { start: 20, edge: "right", tick: 26 }),
        deleteTargetTransition(source, { start: 20 }),
    ]) {
        expect(edit.undo.bias).toBe(0.375);
        const saved = openRide(saveRide(edit.document));
        expect(saveRide(undoTargetTransition(saved, JSON.parse(JSON.stringify(edit.undo))))).toBe(bytes);
        if (edit.undo.kind === "delete-target-transition") continue;
        expect(saved).toMatchObject({ targetTransitions: [{ bias: 0.375 }] });
        const stale = setTargetShape(saved, { start: edit.undo.start, shape: "cubic", bias: 0.5 });
        expect(() => undoTargetTransition(stale.document, edit.undo)).toThrow("do not match");
    }
    for (const shape of [{ shape: "linear" }, { shape: "cubic" }, { shape: "cubic", bias: 0 }] as const) {
        const edit = setTargetShape(source, { start: 20, ...shape });
        expect(edit.undo).not.toHaveProperty("bias");
        expect(saveRide(edit.document)).not.toContain('"bias"');
        expect(saveRide(undoTargetTransition(edit.document, edit.undo))).toBe(bytes);
        expect(() => undoTargetTransition(edit.document, { ...edit.undo, previousBias: 2 })).toThrow("malformed inverse");
    }
    expect(() => undoTargetTransition(source, { ...biased.undo, bias: null })).toThrow("malformed inverse");
    expect(() => undoTargetTransition(source, { ...biased.undo, previousShape: null, previousBias: 1 }))
        .toThrow("malformed inverse");
});

const text = await Bun.file(new URL("./straight.ride.json", import.meta.url)).text();

test("custom entry preserves each preset polynomial with live unequal endpoints", () => {
    const base = openRide(text);
    const start = 23, end = 62, destination = 3.25;
    const neighbor = { start: 2, end: 7, destination: 6, shape: "cubic", bias: 0.25 } as const;
    for (const preset of [{}, { shape: "linear" }, { shape: "cubic" },
        { shape: "cubic", bias: 0.375 }, { shape: "cubic", bias: -0.625 },
        { shape: "cubic", bias: -1 }, { shape: "cubic", bias: 1 }] as const) {
        const source = validateRide({ ...base, version: 2, targetTransitions: [neighbor, { start, end, destination, ...preset }] });
        const { document, undo } = setTargetShape(source, { start, shape: "custom" });
        const saved = openRide(saveRide(document));
        const bias = preset.bias ?? 0;
        const seed = preset.shape === "cubic" ? [0, 0, (1 + bias) / 2, 1, 1] as const : [0, 0.25, 0.5, 0.75, 1] as const;
        expect(saved).toEqual({ ...source, version: 2, targetTransitions: [neighbor, { start, end, destination, shape: "custom", seed }] });
        const receipt = JSON.parse(JSON.stringify(undo));
        expect(saveRide(undoTargetTransition(saved, receipt))).toBe(saveRide(source));
        const upstream = { span: 0, property: "target", key: { tick: 14, value: 8.75, ease: "hold" } } as const;
        const edited = setKey(saved, upstream).document;
        expect(saveRide(undoTargetTransition(edited, receipt))).toBe(saveRide(setKey(source, upstream).document));
        for (const [ride, incoming] of [[source, 6], [saved, 6], [edited, 8.75]] as const) {
            const resolved = resolveRide(ride);
            for (let tick = 0; tick < resolved.length; tick++) {
                const u = (tick - start) / (end - start);
                const progress = preset.shape === "cubic" ? (3 + 3 * bias) * u ** 2 +
                    (-2 - 6 * bias) * u ** 3 + 3 * bias * u ** 4 : u;
                const expected = tick < start ? (tick < 14 ? 6 : incoming) : tick >= end ? destination :
                    incoming + (destination - incoming) * progress;
                expect(targetAt(ride, tick)).toBeCloseTo(expected, 12);
                const { energy } = resolved.intents[tick];
                if (energy.kind !== "driven") throw new Error("expected driven intent");
                expect(energy.target).toBeCloseTo(expected, 12);
            }
        }
    }
});

test("custom edits keep the saved seed and match the entire curve on undo", () => {
    const start = 20;
    const entry = { start, end: 30, destination: 5, shape: "custom", seed: [0, 0.125, 0.25, 0.875, 1] as const };
    const raw = { ...openRide(text), version: 2, targetTransitions: [entry] };
    const source = validateRide(raw);
    const bytes = saveRide(source);
    for (const extra of [{ seed: undefined }, { seed: [0, 1, 2, 1, 1] }, { shape: "linear" },
        { bias: 0 }, { keys: [] }]) {
        expect(() => validateRide({ ...raw, targetTransitions: [{ ...entry, ...extra }] })).toThrow();
    }
    expect(() => setKey(source, { span: 0, property: "target", key: { tick: 25, value: 7, ease: "hold" } }))
        .toThrow("conflicts with a target key");
    const created = createTargetTransition(source, { start: 40, end: 50 });
    expect(saveRide(undoTargetTransition(created.document, created.undo))).toBe(bytes);
    for (const shape of ["linear", "cubic", "custom"] as const) {
        expect(() => setTargetShape(source, { start, shape })).toThrow("cannot replace a custom curve");
    }
    for (const edit of [setTargetDestination(source, { start, destination: 8 }),
        moveTargetTransition(source, { start, newStart: 40 }),
        resizeTargetTransition(source, { start, edge: "right", tick: 35 }), deleteTargetTransition(source, { start })]) {
        expect(edit.undo.seed).toEqual(entry.seed);
        const saved = openRide(saveRide(edit.document));
        const receipt = JSON.parse(JSON.stringify(edit.undo));
        expect(saveRide(undoTargetTransition(saved, receipt))).toBe(bytes);
        if (edit.undo.kind === "delete-target-transition") continue;
        expect(inspectTargetTransition(saved, edit.undo.start).transition.seed).toEqual(entry.seed);
        expect(() => undoTargetTransition(saved, { ...receipt, seed: [0, 0.125, 0.5, 0.875, 1] })).toThrow("do not match");
    }
    expect(() => undoTargetTransition(source, { kind: "set-target-shape", ...entry, previousShape: "linear" }))
        .toThrow("malformed inverse");
    const changed = setTargetDestination(source, { start, destination: 8 }).document;
    expect(targetAt(changed, 25)).toBe(6 + 2 * (1 + 4 * 0.125 + 6 * 0.25 + 4 * 0.875) / 16);
});

test("interior keys add local linear residuals to a live seed", () => {
    const start = 20;
    const entry = { start, end: 28, destination: 6, shape: "custom", seed: [0, 0, 0.5, 1, 1] };
    const neighbor = { start: 40, end: 44, destination: 6.5, shape: "linear" };
    const raw = { ...setKey(openRide(text), { span: 0, property: "accel",
        key: { tick: 0, value: 100, ease: "hold" } }).document, version: 2, targetTransitions: [entry, neighbor] };
    const source = validateRide(raw);
    const pin = (ride: typeof source, tick: number, value: number) => setTargetKey(ride, { start, tick, value });
    const apex = pin(source, 24, 7).document;
    const left = pin(apex, 22, targetAt(apex, 22)).document;
    const pinned = pin(left, 26, targetAt(left, 26)).document;
    const edited = pin(pinned, 24, 7.25);
    const reopened = openRide(saveRide(edited.document));
    expect(saveRide(undoTargetTransition(reopened, JSON.parse(JSON.stringify(edited.undo))))).toBe(saveRide(pinned));
    expect(reopened).toEqual(validateRide({ ...raw, targetTransitions: [{ ...entry, keys: [
        { offset: 2, value: 6.5 }, { offset: 4, value: 7.25 }, { offset: 6, value: 6.5 },
    ] }, neighbor] }));
    for (let tick = 0; tick < 100; tick++) {
        expect(targetAt(pinned, tick)).toBeCloseTo(targetAt(apex, tick), 12);
        const delta = Math.max(0, 1 - Math.abs(tick - 24) / 2) * 0.25;
        expect(targetAt(reopened, tick)).toBeCloseTo(targetAt(pinned, tick) + delta, 12);
    }
    for (const [ride, distance] of [[source, 6.285], [apex, 6.325], [reopened, 6.330]] as const) {
        const { trajectory } = solveRide(ride);
        expect(trajectory.header.endTick).toBe(100);
        expect(tickAt(trajectory, 100).distance).toBeCloseTo(distance, 5);
    }
    for (const [edge, tick, newStart, newEnd, offsets, distance] of [
        ["right", 36, 20, 36, [4, 8, 12], 6.375],
        ["right", 24, 20, 24, [1, 2, 3], 6.3075],
        ["left", 12, 12, 28, [4, 8, 12], 6.375],
        ["left", 24, 24, 28, [1, 2, 3], 6.3075],
    ] as const) {
        const { document, undo } = resizeTargetTransition(reopened, { start, edge, tick });
        const saved = openRide(saveRide(document));
        const values = [6.5, 7.25, 6.5];
        expect(saved).toEqual(validateRide({ ...raw, targetTransitions: [{ ...entry, start: newStart, end: newEnd,
            keys: offsets.map((offset, i) => ({ offset, value: values[i] })),
        }, neighbor] }));
        expect(offsets.map(offset => targetAt(saved, newStart + offset))).toEqual(values);
        expect(undoTargetTransition(saved, JSON.parse(JSON.stringify(undo)))).toEqual(reopened);
        const { trajectory, refusal } = solveRide(saved);
        expect(refusal).toBeUndefined();
        expect(tickAt(trajectory, 100).distance).toBeCloseTo(distance, 5);
    }
    for (const tick of [30, 23]) {
        expect(() => resizeTargetTransition(reopened, { start, edge: "right", tick })).toThrow("integer tick");
    }
    const upstream = { span: 0, property: "target", key: { tick: 10, value: 8, ease: "hold" } } as const;
    const changed = setKey(reopened, upstream).document;
    expect([20, 22, 24, 26, 28].map(tick => targetAt(changed, tick))).toEqual([8, 6.5, 7.25, 6.5, 6]);
    expect(targetAt(changed, 21)).toBeCloseTo(7.25 + 2 * (0.5 * (3 / 16 - 2 / 64) - (3 / 64 - 2 / 512)), 12);
    expect(saveRide(undoTargetTransition(changed, edited.undo))).toBe(saveRide(setKey(pinned, upstream).document));
    const split = pin(changed, 21, targetAt(changed, 21)).document;
    for (let tick = start; tick <= 28; tick++) {
        expect(targetAt(split, tick)).toBeCloseTo(targetAt(changed, tick), 12);
    }
});

test("interior key schema and receipts reject malformed or stale edits", () => {
    const start = 20;
    const entry = { start, end: 28, destination: 6, shape: "custom", seed: [0, 0, 0.5, 1, 1] };
    const raw = { ...openRide(text), version: 2, targetTransitions: [entry] };
    const source = validateRide(raw);
    const pin = (tick: number, value: number) => setTargetKey(source, { start, tick, value });
    for (const tick of [19, 20, 24.5, 28, 29]) expect(() => pin(tick, 7)).toThrow("strictly inside");
    expect(() => pin(24, Infinity)).toThrow("finite");
    const preset = createTargetTransition(openRide(text), { start, end: 28 }).document;
    expect(() => setTargetKey(preset, { start, tick: 24, value: 7 })).toThrow("requires custom");
    const key = { offset: 4, value: 7 };
    for (const keys of [[], [key, key], [key, { ...key, offset: 2 }],
        ...[0, 8, 1.5, NaN, "4"].map(offset => [{ ...key, offset }]),
        [{ ...key, value: Infinity }], [{ ...key, value: "7" }], [{ ...key, ease: "linear" }]]) {
        expect(() => validateRide({ ...raw, targetTransitions: [{ ...entry, keys }] })).toThrow(".keys");
    }
    expect(() => validateRide({ ...raw, targetTransitions: [{ start, end: 28, destination: 6, keys: [key] }] }))
        .toThrow(".keys");
    const edit = pin(24, 7);
    const keyed = edit.document;
    expect(saveRide(undoTargetTransition(keyed, edit.undo))).toBe(saveRide(source));
    expect(() => undoTargetTransition(pin(24, 8).document, edit.undo)).toThrow("do not match");
    expect(() => undoTargetTransition(keyed, { ...edit.undo, offset: 2 })).toThrow("malformed inverse");
    expect(() => undoTargetTransition(keyed, { ...edit.undo, previousValue: "7" })).toThrow("malformed inverse");
    expect(() => undoTargetTransition(keyed, { ...edit.undo, keys: [key, key] })).toThrow("malformed inverse");
    expect(() => undoTargetTransition(keyed, setTargetDestination(source, { start, destination: 6 }).undo))
        .toThrow("do not match");
    const moved = moveTargetTransition(keyed, { start, newStart: 30 });
    expect(targetAt(moved.document, 34)).toBe(7);
    expect(targetAt(moved.document, 24)).toBe(6);
    const destination = setTargetDestination(keyed, { start, destination: 8 });
    expect(targetAt(destination.document, 24)).toBe(7);
    for (const { document, undo } of [moved, destination, deleteTargetTransition(keyed, { start })]) {
        expect(saveRide(undoTargetTransition(openRide(saveRide(document)), JSON.parse(JSON.stringify(undo)))))
            .toBe(saveRide(keyed));
        if (undo.kind !== "delete-target-transition") {
            const stale = setTargetKey(document, { start: undo.start, tick: undo.start + 4, value: 9 }).document;
            expect(() => undoTargetTransition(stale, undo)).toThrow("do not match");
        }
    }
});

test("keyed bounds undo matches pins and checks the restored placement", () => {
    const custom = setTargetShape(createTargetTransition(openRide(text), { start: 20, end: 28 }).document,
        { start: 20, shape: "custom" }).document;
    const source = setTargetKey(custom, { start: 20, tick: 24, value: 7 }).document;
    const { document, undo } = resizeTargetTransition(source, { start: 20, edge: "left", tick: 24 });
    const stale = setTargetKey(document, { start: 24, tick: 26, value: 8 }).document;
    expect(() => undoTargetTransition(stale, undo)).toThrow("do not match");
    expect(() => undoTargetTransition(document, { ...undo, previousStart: 21 })).toThrow("integer tick");
    const blocker = keyAt("target", 22, 8);
    expect(() => undoTargetTransition(setKey(document, blocker).document, undo)).toThrow("target key");
    expect(() => resizeTargetTransition(setKey(document, blocker).document, { start: 24, edge: "left", tick: 20 }))
        .toThrow("target key");
    const impossible = setKey(source, keyAt("normal", 25, -1)).document;
    const resized = resizeTargetTransition(impossible, { start: 20, edge: "right", tick: 36 });
    const saved = openRide(saveRide(resized.document));
    expect(solveRide(saved).refusal).toMatchObject({ tick: 25, reason: "unsatisfiable" });
    expect(undoTargetTransition(saved, resized.undo)).toEqual(impossible);
});

test("keyed resize uses exact arithmetic near the tick limit without solving", () => {
    const base = openRide(text);
    const duration = 2 ** 52;
    const start = 1;
    const entry = { start, end: start + duration, destination: 6, shape: "custom", seed: [0, 0, 0.5, 1, 1] };
    const raw = { ...base, version: 2, spans: [{ ...base.spans[0], end: Number.MAX_SAFE_INTEGER }] };
    const source = validateRide({ ...raw, targetTransitions: [{ ...entry, keys: [{ offset: duration - 1, value: 7 }] }] });
    // (d - 1)(d + 1)/d = d - 1/d, which rounds to d in Number arithmetic.
    expect(() => resizeTargetTransition(source, { start, edge: "right", tick: start + duration + 1 }))
        .toThrow("integer tick");
    expect(() => resizeTargetTransition(source, { start, edge: "right", tick: 2 ** 53 })).toThrow("safe integer");
    expect(() => resizeTargetTransition(source, { start, edge: "left", tick: -1 })).toThrow("safe integer");
    expect(() => resizeTargetTransition(source, { start, edge: "right", tick: start })).toThrow("end after start");
    const exact = validateRide({ ...raw, targetTransitions: [{ ...entry, keys: [{ offset: duration / 2, value: 8 }] }] });
    const resized = resizeTargetTransition(exact, { start, edge: "right", tick: Number.MAX_SAFE_INTEGER - 2 });
    expect(resized.undo.keys).toEqual([{ offset: 2 ** 52 - 2, value: 8 }]);
    expect(undoTargetTransition(openRide(saveRide(resized.document)), resized.undo)).toEqual(exact);
});

test("target inspection is limited to the selected transition's inclusive bounds", () => {
    const first = createTargetTransition(openRide(text), { start: 20, end: 24 }).document;
    const edited = setTargetDestination(first, { start: 20, destination: 5 }).document;
    const second = createTargetTransition(edited, { start: 30, end: 34 }).document;
    const source = setTargetDestination(second, { start: 30, destination: 7 }).document;
    expect(inspectTargetTransition(source, 20)).toEqual(inspectTargetTransition(source, 20, 20));
    expect(inspectTargetTransition(source, 20, 20)).toMatchObject({ tick: 20, targetMps: 6 });
    expect(inspectTargetTransition(source, 20, 24)).toMatchObject({ tick: 24, targetMps: 5 });
    expect(inspectTargetTransition(source, 30, 32)).toMatchObject({ tick: 32, targetMps: 6 });
    for (const tick of [32, 19, 21.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
        expect(() => inspectTargetTransition(source, 20, tick), `tick ${tick}`).toThrow(/20.*24/);
    }
});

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

test("set-key replaces only the addressed JSON key and undoes the replacement", () => {
    const source = openRide(text);
    source.spans[0].normal.push({ tick: 25, value: 2, ease: "hold" }, { tick: 40, value: 3, ease: "hold" });
    const { document, undo } = setKey(source, { span: 0, property: "normal",
        key: JSON.parse('{"tick":25,"value":4,"ease":"linear"}') });
    expect(document.spans[0].normal).toEqual([
        source.spans[0].normal[0], { tick: 25, value: 4, ease: "linear" }, source.spans[0].normal[2],
    ]);
    expect(undo).toMatchObject({ tick: 25, previous: { value: 2, ease: "hold" } });
    expect(saveRide(undoSetKey(document, undo))).toBe(saveRide(source));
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
    const left = { span: 0, property: "normal", key: { tick: 50, value: 4, ease: "hold" } } as const;
    const right = { span: 1, property: "normal", key: { tick: 50, value: 4, ease: "hold" } } as const;
    const edit = setSavedKey(source, left);
    const across = setSavedKey(edit.document, right);
    expect(saveRide(source)).toBe(before);
    expect(across.document.spans.map(span => span.normal.at(-1)?.value)).toEqual([4, 4]);
    const reopened = openRide(saveRide(across.document));
    const restored = undoSavedKey(reopened, JSON.parse(JSON.stringify(edit.undo)));
    expect(restored.spans[0]).toEqual(source.spans[0]);
    expect(restored.spans[1]).toEqual(across.document.spans[1]);
    expect(saveRide(undoSavedKey(restored, JSON.parse(JSON.stringify(across.undo))))).toBe(before);
});

test("saved key undo refuses to restore an interpolation across a later transition", () => {
    const ramp = setKey(openRide(text), keyAt("target", 75, 8)).document;
    const source = setKey(ramp, keyAt("target", 0, 6, "linear")).document;
    const edit = setSavedKey(source, keyAt("target", 0, 6, "hold"));
    const later = createTargetTransition(edit.document, { start: 25, end: 50 }).document;
    expect(() => undoSavedKey(later, edit.undo)).toThrow("target interpolation");
});

test("set-key rejects a nonexistent span, a tick outside the span, and an invalid property value", () => {
    const source = openRide(text);
    const key = { tick: 25, value: -1, ease: "hold" } as const;
    expect(() => setKey(source, { span: 1, property: "normal", key })).toThrow("span");
    expect(() => setKey(source, { span: 0, property: "normal", key: { ...key, tick: 101 } })).toThrow("tick");
    expect(() => setKey(source, { span: 0, property: "accel", key })).toThrow("value");
});

test("set-key rejects unknown and missing key members", () => {
    const source = openRide(text);
    const apply = (key: Parameters<typeof setKey>[1]["key"]) => setKey(source, { span: 0, property: "normal", key });
    expect(() => apply(JSON.parse('{"tick":25,"value":-1,"ease":"hold","easing":"linear"}')))
        .toThrow("easing: unknown member");
    expect(() => apply(JSON.parse('{"tick":25,"value":-1}'))).toThrow("ease: missing member");
});

test.each([false, true])("set-key rejects a tick getter without reading it (unknown member: %s)", extra => {
    const source = openRide(text);
    let reads = 0;
    const key = {
        get tick() { reads++; Reflect.deleteProperty(this, "easing"); return 25; },
        value: -1,
        ease: "hold" as const,
        ...(extra ? { easing: "linear" } : {}),
    };
    expect(() => setKey(source, { span: 0, property: "normal", key }))
        .toThrow(extra ? "easing: unknown member" : "tick: expected an enumerable data property");
    expect(reads).toBe(0);
    expect(Object.hasOwn(key, "easing")).toBe(extra);
    expect(saveRide(source)).toBe(text);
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
    const cubic = createTargetTransition(source, { start: 25, end: 50 });
    const created = setTargetShape(cubic.document, { start: 25, shape: "linear" });
    expect(created.document).toMatchObject({ version: 2,
        targetTransitions: [{ start: 25, end: 50, destination: 6, shape: "linear" }] });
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
    const removed = undoCreateTargetTransition(undoTargetTransition(restored, created.undo), cubic.undo);
    expect(removed.version).toBe(1);
    expect(removed.spans).toEqual(nextKey.spans);
    expect(targetAt(removed, 50)).toBe(6.4);
    expect(saveRide(undoCreateTargetTransition(cubic.document, cubic.undo))).toBe(original);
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

function timingRide() {
    let source = openRide(text);
    for (const key of [keyAt("target", 0, 6, "linear"), keyAt("target", 15, 6.5),
        keyAt("target", 65, 8), keyAt("normal", 72, 1.25)]) {
        source = setKey(source, key).document;
    }
    return validateRide({ ...source, version: 2, targetTransitions: [
        { start: 20, end: 30, destination: 7 },
        { start: 40, end: 50, destination: 9 },
        { start: 80, end: 90, destination: 10 },
    ] });
}

test("move and edge resize reinterpolate from the final incoming target, not the old curve", () => {
    const source = timingRide();
    const bytes = saveRide(source);
    const moved = moveTargetTransition(source, { start: 40, newStart: 67 });
    expect(moved.document).toEqual({ ...source, version: 2, targetTransitions: [
        { start: 20, end: 30, destination: 7 }, { start: 67, end: 77, destination: 9 },
        { start: 80, end: 90, destination: 10 },
    ] });
    expect([40, 64, 67, 72, 77, 80].map(tick => targetAt(moved.document, tick))).toEqual([7, 7, 8, 8.5, 9, 9]);
    const left = resizeTargetTransition(source, { start: 40, edge: "left", tick: 45 });
    expect(left.document).toMatchObject({ targetTransitions: [
        { start: 20, end: 30, destination: 7 }, { start: 45, end: 50, destination: 9 },
        { start: 80, end: 90, destination: 10 },
    ] });
    expect([45, 47, 50].map(tick => targetAt(left.document, tick))).toEqual([7, expect.closeTo(7.8, 10), 9]);
    const right = resizeTargetTransition(source, { start: 40, edge: "right", tick: 45 });
    expect(right.document).toMatchObject({ targetTransitions: [
        { start: 20, end: 30, destination: 7 }, { start: 40, end: 45, destination: 9 },
        { start: 80, end: 90, destination: 10 },
    ] });
    expect([40, 42, 45, 50].map(tick => targetAt(right.document, tick)))
        .toEqual([7, expect.closeTo(7.8, 10), 9, 9]);
    for (const edit of [moved, left, right]) {
        expect(edit.document.spans).toEqual(source.spans);
        expect(saveRide(undoTargetTransition(edit.document, edit.undo))).toBe(bytes);
    }
    expect(saveRide(source)).toBe(bytes);
});

test("move crosses authored material and reorders; conflicts are checked at the final bounds", () => {
    const source = timingRide();
    const moved = moveTargetTransition(source, { start: 20, newStart: 51 });
    expect(moved.document).toMatchObject({ targetTransitions: [
        { start: 40, end: 50, destination: 9 }, { start: 51, end: 61, destination: 7 },
        { start: 80, end: 90, destination: 10 },
    ] });
    expect(targetAt(moved.document, 51)).toBe(9);
    expect(undoTargetTransition(moved.document, moved.undo)).toEqual(source);
    for (const [newStart, diagnostic] of [
        [2, "target interpolation"], [55, "target key"], [65, "target key"],
        [30, "cannot share ticks"], [75, "cannot share ticks"], [0, "inside one span"],
        [90, "inside one span"], [-1, "safe integer"], [51.5, "safe integer"],
        [Number.MAX_SAFE_INTEGER, "safe integer"],
    ] as const) {
        expect(() => moveTargetTransition(source, { start: 40, newStart })).toThrow(diagnostic);
    }
    for (const [edge, tick, diagnostic] of [
        ["left", 50, "end after start"], ["right", 39, "end after start"],
        ["left", 30, "cannot share ticks"], ["right", 65, "target key"],
        ["right", 50.5, "safe integer"], ["right", 100, "inside one span"],
    ] as const) {
        expect(() => resizeTargetTransition(source, { start: 40, edge, tick })).toThrow(diagnostic);
    }
    expect(() => moveTargetTransition(openRide(text), { start: 40, newStart: 50 })).toThrow("existing transition");
    expect(() => resizeTargetTransition(source, { start: 41, edge: "right", tick: 55 })).toThrow("existing transition");
});

test("move can enter a receiving span but may not touch or straddle its seam", () => {
    const original = timingRide();
    const [first] = original.spans;
    const next = openRide(text).spans[0];
    next.start = 65;
    for (const keys of [next.normal, next.lateral, next.roll, next.target, next.accel]) keys[0].tick = 65;
    next.target[0].value = 8;
    const source = validateRide({ ...original, spans: [
        { ...first, end: 65, target: first.target.slice(0, 2), normal: first.normal.slice(0, 1) }, next,
    ] });
    const moved = moveTargetTransition(source, { start: 40, newStart: 67 });
    expect([64, 67, 72, 77, 80].map(tick => targetAt(moved.document, tick))).toEqual([7, 8, 8.5, 9, 9]);
    expect(moved.document.spans).toEqual(source.spans);
    expect(undoTargetTransition(moved.document, moved.undo)).toEqual(source);
    for (const newStart of [55, 60, 65]) {
        expect(() => moveTargetTransition(source, { start: 40, newStart })).toThrow("inside one span");
    }
    expect(() => resizeTargetTransition(source, { start: 40, edge: "right", tick: 66 })).toThrow("inside one span");
});

test("deleting an interior transition extends the upstream hold and changes the next incoming target", () => {
    const timing = timingRide();
    const [span] = timing.spans;
    const source = validateRide({ ...timing, spans: [{ ...span, target: span.target.slice(0, 2) }] });
    const { document, undo } = deleteTargetTransition(source, { start: 40 });
    expect(document).toEqual({ ...source, version: 2, targetTransitions: [
        { start: 20, end: 30, destination: 7 }, { start: 80, end: 90, destination: 10 },
    ] });
    expect(undo).toEqual({ kind: "delete-target-transition", start: 40, end: 50, destination: 9 });
    const ticks = [35, 40, 45, 50, 65, 80, 85, 90, 95];
    const targets = [7, 7, 7, 7, 7, 7, 8.5, 10, 10];
    expect(ticks.map(tick => targetAt(document, tick))).toEqual(targets);
    expect(targetAt(source, 45)).toBe(8);
    expect(targetAt(source, 85)).toBe(9.5);
    const { intents } = resolveRide(document);
    expect(ticks.map(tick => intents[tick].energy)).toMatchObject(targets.map(target => ({ kind: "driven", target })));
    expect(undoTargetTransition(document, undo)).toEqual(source);
    const edit = (ride: typeof source) => setKey(setTargetDestination(ride, { start: 80, destination: 11 }).document,
        keyAt("normal", 45, 2)).document;
    expect(undoTargetTransition(edit(document), undo)).toEqual(edit(source));
    expect(() => undoTargetTransition(source, undo)).toThrow("cannot share ticks");
    const occupied = createTargetTransition(document, { start: 42, end: 47 }).document;
    expect(() => undoTargetTransition(occupied, undo)).toThrow("cannot share ticks");
    const keyed = setKey(document, keyAt("target", 45, 8)).document;
    expect(() => undoTargetTransition(keyed, undo)).toThrow("target key");
    expect(() => undoTargetTransition(document, { ...undo, previousVersion: 1 })).toThrow("malformed inverse");
});

test("deleting the sole transition keeps v2 and requires an existing start tick", () => {
    const legacy = openRide(text);
    const source = createTargetTransition(legacy, { start: 25, end: 50 }).document;
    const { document, undo } = deleteTargetTransition(source, { start: 25 });
    expect(document).toEqual({ ...legacy, version: 2, targetTransitions: [] });
    expect(targetAt(document, 50)).toBe(6);
    expect(undoTargetTransition(document, undo)).toEqual(source);
    for (const [ride, start] of [[source, 26], [document, 25], [legacy, 25]] as const) {
        expect(() => deleteTargetTransition(ride, { start })).toThrow("existing transition");
    }
    expect(() => undoTargetTransition(legacy, undo)).toThrow("requires a v2 ride");
});

test("timing undo requires the post-edit tuple and revalidates the former interval", () => {
    const source = timingRide();
    const { document, undo } = moveTargetTransition(source, { start: 40, newStart: 67 });
    const other = setTargetDestination(document, { start: 80, destination: 11 }).document;
    const upstream = setKey(other, keyAt("normal", 45, 2)).document;
    expect(undoTargetTransition(upstream, undo)).toEqual(setKey(
        setTargetDestination(source, { start: 80, destination: 11 }).document, keyAt("normal", 45, 2),
    ).document);
    const stale = [
        moveTargetTransition(document, { start: 67, newStart: 68 }).document,
        resizeTargetTransition(document, { start: 67, edge: "right", tick: 78 }).document,
        setTargetDestination(document, { start: 67, destination: 10 }).document,
    ];
    expect(() => undoTargetTransition(stale[0], undo)).toThrow("existing transition");
    for (const edited of stale.slice(1)) expect(() => undoTargetTransition(edited, undo)).toThrow("do not match");
    const occupied = createTargetTransition(document, { start: 42, end: 47 }).document;
    expect(() => undoTargetTransition(occupied, undo)).toThrow("cannot share ticks");
    const keyed = setKey(document, keyAt("target", 45, 8)).document;
    expect(() => undoTargetTransition(keyed, undo)).toThrow("target key");
    expect(() => undoTargetTransition(document, { ...undo, previousEnd: 39 })).toThrow("malformed inverse");
});
