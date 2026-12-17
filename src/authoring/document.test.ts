import { expect, test } from "bun:test";
import { evaluateRide } from "../trajectory/ride";
import { tickAt } from "../trajectory/trajectory";
import { openRide, openSavedRide, resolveRide, saveKex, saveRide, solveRide, targetAt } from "./document";

const text = await Bun.file(new URL("./straight.ride.json", import.meta.url)).text();

test("resolved roll holds the transition destination until the next roll key", () => {
    const base = openRide(text);
    base.spans[0].roll = [{ tick: 0, value: 1, ease: "hold" }, { tick: 80, value: 0, ease: "hold" }];
    const { intents } = resolveRide(openRide(JSON.stringify({ ...base, version: 2, targetTransitions: [],
        rollTransitions: [{ start: 30, end: 60, destination: 2, shape: "cubic" }],
    })));
    expect(intents[79].shape).toMatchObject({ kind: "forces", roll: 2 });
    expect(intents[80].shape).toMatchObject({ kind: "forces", roll: 0 });
});

function reverseMembers(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(reverseMembers);
    if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reverseMembers(item)]));
    }
    return value;
}

test("the saved straight opens and saves to canonical bytes regardless of member order", () => {
    expect(saveRide(openSavedRide(JSON.stringify(reverseMembers(JSON.parse(text)))))).toBe(text);
});

// kex2d/tests/fixtures/cli/circular-arc.kex at edef06b, e065ffb, c5cdfc9 and ade3e81 respectively.
test.each([1, 2, 3, 4])("reject archived Kex2D v%i before motion dispatch", async version => {
    const archived = await Bun.file(`${import.meta.dir}/archive/circular-arc-v${version}.kex`).text();
    expect(JSON.parse(archived).version).toBe(version);
    for (const open of [openRide, openSavedRide]) expect(() => open(archived)).toThrow("Kex2D");
});

test.each(["straight", "retime", "body-rates", "geometric-handoff", "first-drop", "manual"])(
    "%s imports every authored field and reopens as canonical native bytes", async name => {
        const authored = JSON.parse(await Bun.file(`${import.meta.dir}/${name}.ride.json`).text());
        const native = saveKex(openSavedRide(JSON.stringify(reverseMembers(authored))));
        expect(native).toBe(`${JSON.stringify({ kex: 1, ...authored }, null, 2)}\n`);
        const reopened = openSavedRide(native);
        expect(reopened).toEqual(authored);
        expect(saveKex(reopened)).toBe(native);
        if (authored.version <= 2) expect(openRide(native)).toEqual(authored);
    });

test("both readers reject ambiguous, malformed and unsupported files", () => {
    const native = saveKex(openRide(text));
    for (const open of [openRide, openSavedRide]) {
        expect(() => open(native.slice(0, -2))).toThrow("malformed JSON");
        expect(() => open(native.replace('"kex": 1', '"kex": 2'))).toThrow("unsupported file revision");
        expect(() => open(native.replace('"version": 1', '"version": 99'))).toThrow("unsupported version");
        expect(() => open(native.replace('{', '{"kex": 1,'))).toThrow("duplicate JSON member");
        expect(() => open(text.replace('"speed":', '"\\u0073peed": 7, "speed":'))).toThrow("initial.speed: duplicate");
        expect(() => open(native.replace('{', '{"track": {},'))).toThrow("Kex2D");
        expect(() => open(native.replace('{', '{"scene": {},'))).toThrow("root.scene: unknown member");
    }
});

test("native numbers preserve signed zeros, adjacent doubles and finite extremes", () => {
    const doc = openRide(text);
    doc.initial.position = [-0, Number.MIN_VALUE, 1 + Number.EPSILON];
    doc.constants.mass = Number.MAX_VALUE;
    const bytes = saveKex({ ...doc, version: 2, rollTransitions: [],
        targetTransitions: [{ start: 2, end: 4, destination: -0, shape: "cubic", bias: -0 }] });
    const reopened = openRide(bytes);
    expect(reopened.initial.position).toEqual(doc.initial.position);
    expect(reopened.initial.position[0]).toBe(-0);
    expect(reopened.constants.mass).toBe(Number.MAX_VALUE);
    if (reopened.version !== 2) throw new Error("expected v2");
    expect(reopened.rollTransitions).toEqual([]);
    expect(reopened.targetTransitions[0].bias).toBe(-0);
    expect(reopened.targetTransitions[0].destination).toBe(-0);
    expect(saveKex(reopened)).toBe(bytes);
    reopened.targetTransitions[0].destination = 7;
    expect(saveKex(reopened)).toBe(bytes.replace('"destination": -0', '"destination": 7'));
});

test("a measured rail offset survives saving and must be finite", () => {
    const doc = JSON.parse(text);
    doc.constants.heartToRail = -1.2;
    expect(openSavedRide(saveRide(openSavedRide(JSON.stringify(doc)))).constants.heartToRail).toBe(-1.2);
    doc.constants.heartToRail = null;
    expect(() => openSavedRide(JSON.stringify(doc))).toThrow("heartToRail");
});

test("opening rejects malformed authored data, not physical refusals", () => {
    const invalid: [string, (doc: ReturnType<typeof openRide>) => void][] = [
        ["version", doc => Object.assign(doc, { version: 3 })],
        ["targetTransitions", doc => Object.assign(doc, { targetTransitions: [] })],
        ["initial", doc => Object.assign(doc.initial, { distance: 0 })],
        ["rotation", doc => { doc.initial.rotation = [0, 0, 0, 2]; }],
        ["mass", doc => { doc.constants.mass = 0; }],
        ["spans", doc => { doc.spans = []; }],
        ["start", doc => { doc.spans[0].start = 1; }],
        ["end", doc => { doc.spans[0].end = 1.5; }],
        ["normal", doc => { doc.spans[0].normal = []; }],
        ["tick", doc => { doc.spans[0].normal[0].tick = 1; }],
        ["tick", doc => { doc.spans[0].normal.push({ tick: 101, value: 1, ease: "hold" }); }],
        ["tick", doc => { doc.spans[0].normal.push({ ...doc.spans[0].normal[0] }); }],
        ["ease", doc => Object.assign(doc.spans[0].normal[0], { ease: "spline" })],
        ["value", doc => { doc.spans[0].accel[0].value = -1; }],
    ];
    expect(() => openRide("{")).toThrow("ride document JSON");
    expect(() => openRide(text.replace('"speed": 6', '"speed": 1e400'))).toThrow("speed");
    for (const [field, mutate] of invalid) {
        const doc = openRide(text);
        mutate(doc);
        expect(() => openRide(JSON.stringify(doc)), field).toThrow(field);
    }
    const refused = solveRide(openRide(text.replace('"speed": 6', '"speed": 4')));
    expect(refused.refusal).toMatchObject({ tick: 0, reason: "unsatisfiable", quantity: "speed magnitude" });
});

test("unshaped v2 round-trips only bounds and destination alongside unchanged legacy content", () => {
    const base = { ...JSON.parse(text), version: 2 };
    const entry = { start: 25, end: 50, destination: 7 };
    const authored = { ...base, targetTransitions: [entry] };
    const canonical = `${JSON.stringify(authored, null, 2)}\n`;
    const reopened = openSavedRide(JSON.stringify(reverseMembers(authored)));
    expect(saveRide(reopened)).toBe(canonical);
    expect(resolveRide(reopened)).toEqual(resolveRide(openRide(canonical)));
    expect(() => openRide(JSON.stringify(base))).toThrow("targetTransitions");
    for (const extra of [{ incoming: 6 }, { property: "normal" }, { ease: "hold" }]) {
        expect(() => openRide(JSON.stringify({ ...base, targetTransitions: [{ ...entry, ...extra }] })))
            .toThrow("unknown member");
    }
    for (const bad of [{ start: 25.5 }, { end: 25 }, { destination: null }, { shape: null }, { shape: "hold" }]) {
        expect(() => openRide(JSON.stringify({ ...base, targetTransitions: [{ ...entry, ...bad }] })))
            .toThrow("targetTransitions[0]");
    }
    authored.spans[0].target.push({ tick: 30, value: 8, ease: "hold" });
    expect(() => openRide(JSON.stringify(authored))).toThrow("conflicts with a target key");
});

test("saved cubic, explicit linear, and unshaped v2 sample decreasing targets without changing endpoints or hold", () => {
    const base = { ...JSON.parse(text), version: 2 };
    for (const [shape, interior] of [
        ["cubic", [5.84375, 5.5, 5.15625]],
        ["linear", [5.75, 5.5, 5.25]],
        [undefined, [5.75, 5.5, 5.25]],
    ] as const) {
        const authored = { ...base, targetTransitions: [{ start: 20, end: 24, destination: 5, shape }] };
        const bytes = `${JSON.stringify(authored, null, 2)}\n`;
        const doc = openRide(bytes);
        expect(saveRide(doc)).toBe(bytes);
        const ticks = [19, 20, 21, 22, 23, 24, 25, 99];
        const values = [6, 6, ...interior, 5, 5, 5];
        expect(ticks.map(tick => targetAt(doc, tick))).toEqual(values);
        const { intents } = resolveRide(doc);
        expect(ticks.map(tick => intents[tick].energy)).toEqual(values.map(target => ({ kind: "driven", target, accel: 1 })));
    }
});

test("cubic bias advances progress in either direction and integrates the reachable straight", () => {
    const base = { ...JSON.parse(text), version: 2 };
    base.spans[0].accel[0].value = 100;
    for (const [bias, interior] of [
        [1, [5.73828125, 5.3125, 5.05078125]],
        [-1, [5.94921875, 5.6875, 5.26171875]],
        [0.5, [5.791015625, 5.40625, 5.103515625]],
        [0, [5.84375, 5.5, 5.15625]],
    ] as const) {
        const entry = { start: 20, end: 24, destination: 5, shape: "cubic", bias };
        const authored = { ...base, targetTransitions: [entry] };
        const doc = openRide(JSON.stringify(authored));
        const ticks = [19, 20, 21, 22, 23, 24, 25, 99];
        expect(ticks.map(tick => targetAt(doc, tick))).toEqual([6, 6, ...interior, 5, 5, 5]);
        expect(saveRide(doc)).toBe(`${JSON.stringify(authored, null, 2)}\n`);
        const solved = solveRide(doc);
        expect(solved.trajectory.header).toMatchObject({ endReason: "complete", endTick: 100 });
        // Sum tick intervals at prescribed speeds (trapezoids, 0.01 s each).
        expect(tickAt(solved.trajectory, 100).distance).toBeCloseTo(5.23 - 0.003984375 * bias, 6);
        const rising = openRide(JSON.stringify({ ...authored, targetTransitions: [{ ...entry, destination: 7 }] }));
        expect(ticks.map(tick => targetAt(rising, tick))).toEqual([6, 6, ...interior.map(v => 12 - v), 7, 7, 7]);

        // At both joins the adjacent interior sample is within O(u²), not O(u).
        const gentle = openRide(JSON.stringify({ ...authored, targetTransitions: [{ ...entry, end: 80 }] }));
        expect(Math.abs(6 - targetAt(gentle, 21))).toBeLessThan(6 / 60 ** 2);
        expect(Math.abs(5 - targetAt(gentle, 79))).toBeLessThan(6 / 60 ** 2);
    }
});

test("bias requires explicit cubic and a finite value within the closed interval", () => {
    const base = { ...JSON.parse(text), version: 2 };
    const entry = { start: 20, end: 24, destination: 5, shape: "cubic" };
    for (const extra of [{ bias: 1.01 }, { bias: -1.01 }, { bias: "0.5" }, { bias: null },
        { bias: 0, shape: "linear" }, { bias: 1, shape: undefined }]) {
        expect(() => openRide(JSON.stringify({ ...base, targetTransitions: [{ ...entry, ...extra }] }))).toThrow(".bias");
    }
    const overflow = JSON.stringify({ ...base, targetTransitions: [{ ...entry, bias: 100 }] }).replace('"bias":100', '"bias":1e400');
    expect(() => openRide(overflow)).toThrow(".bias");
});

test("saved v1 target keys still interpolate and hold as authored", () => {
    const source = openRide(text);
    source.spans[0].target = [{ tick: 0, value: 6, ease: "linear" }, { tick: 4, value: 5, ease: "hold" }];
    const bytes = `${JSON.stringify(source, null, 2)}\n`;
    const doc = openRide(bytes);
    expect(saveRide(doc)).toBe(bytes);
    expect([0, 1, 2, 3, 4, 5].map(tick => targetAt(doc, tick))).toEqual([6, 5.75, 5.5, 5.25, 5, 5]);
});

test("open rejects initial states that cannot publish at tick zero without changing valid source values", () => {
    expect(() => openRide(text.replace('"speed": 6', '"speed": 1e40'))).toThrow("initial.speed");
    const doc = openRide(text);
    doc.initial.position = [1e40, 0, 0];
    expect(() => openRide(JSON.stringify(doc))).toThrow("initial.position");
    doc.initial.position = [0, 0, 0];
    doc.initial.rotation = [0, 0, 0, 1.00009999];
    expect(() => openRide(JSON.stringify(doc))).toThrow("initial.rotation");
    doc.initial.rotation = [0, 0, 0, 1.00001];
    doc.initial.position = [0.1, 0, 0];
    doc.initial.speed = 6.1;
    expect(openRide(saveRide(doc)).initial).toEqual(doc.initial);
});

test("keys take effect at their ticks and an end key shapes but never owns the seam", () => {
    const doc = openRide(text);
    const span = doc.spans[0];
    span.end = 4;
    span.normal.push({ tick: 2, value: 3, ease: "linear" }, { tick: 4, value: 9, ease: "hold" });
    span.target.push({ tick: 1, value: 8, ease: "linear" });
    span.accel.push({ tick: 3, value: 2, ease: "hold" });
    const next = openRide(text).spans[0];
    next.start = 4;
    next.end = 6;
    for (const keys of [next.normal, next.lateral, next.roll, next.target, next.accel]) keys[0].tick = 4;
    doc.spans.push(next);
    const { length, intents } = resolveRide(openRide(saveRide(doc)));
    expect(length).toBe(6);
    expect(intents.map(({ shape }) => shape)).toEqual([1, 1, 3, 6, 1, 1].map(normal => ({
        kind: "forces", normal, lateral: 0, roll: 0,
    })));
    expect(intents.map(({ energy }) => energy)).toEqual([
        [6, 1], [8, 1], [8, 1], [8, 2], [6, 1], [6, 1],
    ].map(([target, accel]) => ({ kind: "driven", target, accel })));
});

test("the saved force/driven straight matches dense evaluation and ends six metres forward", () => {
    const solved = solveRide(openRide(text));
    const direct = evaluateRide({
        length: 100, rate: 100,
        initial: { position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: 6, distance: 0 },
        constants: { g: 9.81, heartToCom: -0.9, mass: 500, friction: 0.03, drag: 2e-5 },
        intents: Array.from({ length: 100 }, () => ({
            shape: { kind: "forces", normal: 1, lateral: 0, roll: 0 },
            energy: { kind: "driven", target: 6, accel: 1 },
        })),
    });
    expect(solved.length).toBe(100);
    expect(solved.refusal).toBeUndefined();
    expect(solved.trajectory.header).toMatchObject({ endReason: "complete", endTick: 100, rate: 100 });
    const end = tickAt(solved.trajectory, 100);
    expect(end.position[0]).toBeCloseTo(0, 5);
    expect(end.position[1]).toBeCloseTo(0, 5);
    expect(end.position[2]).toBeCloseTo(-6, 5);
    expect(end.speed).toBeCloseTo(6, 5);
    expect(solved.trajectory).toEqual(direct.trajectory);
});
