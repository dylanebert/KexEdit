import { expect, test } from "bun:test";
import { openSavedRide, readLaneDocument, saveKex, saveRide } from "./document";
import { applyOps, type RideOp } from "./ops";
import firstDrop from "./first-drop.ride.json";

const ride = readLaneDocument(firstDrop);
const bytes = saveRide(ride);

function roundTrip(ops: RideOp[]) {
    const edited = applyOps(ride, ops);
    expect(saveRide(edited.document)).not.toBe(bytes);
    expect(saveRide(applyOps(edited.document, edited.inverse).document)).toBe(bytes);
    expect(saveRide(ride)).toBe(bytes);
    return edited;
}

test("native v5 edits one Bezier control and undoes after reopen without touching signed zero", () => {
    const native = saveKex({ ...ride, initial: { ...ride.initial, position: [-0, 0, 0] } });
    const source = openSavedRide(native);
    if (source.version !== 5) throw new Error("expected v5");
    const { document, inverse } = applyOps(source, [
        { p: ["transitions", 0, "shape", "params", 0], ld: 2.1056031633421624 },
        { p: ["transitions", 0, "shape", "params", 0], li: 2 },
    ]);
    expect(saveKex(document)).toBe(native.replace("2.1056031633421624", "2"));
    const reopened = openSavedRide(saveKex(document));
    if (reopened.version !== 5) throw new Error("expected v5");
    expect(saveKex(applyOps(reopened, inverse).document)).toBe(native);
});

test("object replacement, insertion and deletion compose and undo in reverse order", () => {
    const { document } = roundTrip([
        { p: ["initial", "speed"], od: ride.initial.speed, oi: 8 },
        { p: ["initial", "speed"], od: 8, oi: 9 },
        { p: ["initialLanes", "yaw"], od: { value: 0, quantity: "lateralG" } },
        { p: ["initialLanes", "yaw"], oi: { quantity: "lateralG", value: 1 } },
    ]);
    expect(document.initial.speed).toBe(9);
    expect(document.initialLanes.yaw?.value).toBe(1);
});

test("only the final result must satisfy the reader, and undo survives canonical save", () => {
    const { document, inverse } = applyOps(ride, [
        { p: ["initial", "speed"], od: ride.initial.speed },
        { p: ["initial", "speed"], oi: -0 },
    ]);
    const reopened = openSavedRide(saveRide(document));
    if (reopened.version !== 5) throw new Error("expected v5");
    expect(reopened.initial.speed).toBe(-0);
    expect(saveRide(applyOps(reopened, inverse).document)).toBe(bytes);
});

test("list deletion and insertion use the evolving indices and undo to canonical bytes", () => {
    const original = ride.transitions[0]!;
    const replacement = { ...original, to: original.to + 1 };
    const { document, inverse } = roundTrip([
        { p: ["transitions", 0], ld: original },
        { p: ["transitions", 0], li: replacement },
    ]);
    expect(document.transitions[0]).toEqual(replacement);
    expect(inverse).toEqual([
        { p: ["transitions", 0], ld: replacement },
        { p: ["transitions", 0], li: original },
    ]);
});

test("root replacement uses the empty JSON0 path", () => {
    const { document } = roundTrip([{ p: [], od: ride, oi: { ...ride, length: 651 } }]);
    expect(document.length).toBe(651);
});

test("a bounds edit may repair temporary disorder but may not commit reordered paths", () => {
    const moveStart: RideOp = { p: ["transitions", 0, "start"], od: 0, oi: 326 };
    roundTrip([
        moveStart,
        { p: ["transitions", 1, "start"], od: 325, oi: 400 },
        { p: ["transitions", 0, "end"], od: 325, oi: 400 },
    ]);
    expect(() => applyOps(ride, [
        { p: ["transitions", 0, "start"], od: 0, oi: 651 },
        { p: ["transitions", 0, "end"], od: 325, oi: 652 },
        { p: ["length"], od: 650, oi: 652 },
    ])).toThrow("noncanonical transition order");
});

test("a result at the wrong index is refused even if the reader could sort it", () => {
    const yaw = { ...ride.transitions[0]!, lane: "yaw", quantity: "lateralG" };
    roundTrip([{ p: ["transitions", 1], li: yaw }]);
    expect(() => applyOps(ride, [{ p: ["transitions", 0], li: yaw }]))
        .toThrow("invalid result: noncanonical transition order");
    expect(saveRide(ride)).toBe(bytes);
});

test("list ops, like object ops, are judged only by the final result", () => {
    const yaw = { ...ride.transitions[0]!, lane: "yaw", quantity: "lateralG" };
    const original = ride.transitions[0]!;
    const finalValid: RideOp[][] = [
        [{ p: ["transitions", 0], li: yaw }, { p: ["transitions", 0], ld: yaw }],
        [
            { p: ["transitions", 0, "start"], od: original.start, oi: 326 },
            { p: ["transitions", 0], ld: { ...original, start: 326 } },
        ],
    ];
    for (const ops of finalValid) {
        const edited = applyOps(ride, ops);
        expect(saveRide(applyOps(edited.document, edited.inverse).document)).toBe(bytes);
    }
    // Indices computed against the final layout: insert yaw@100 after pitch@325, then delete pitch@325.
    const later = { lane: "yaw", quantity: "lateralG", start: 100, end: 350, to: 0.5, shape: { id: "linear", params: null } } as const;
    const { document } = roundTrip([
        { p: ["transitions", 2], li: later },
        { p: ["transitions", 1], ld: ride.transitions[1] },
    ]);
    expect(document.transitions).toEqual([ride.transitions[0], later]);
    expect(saveRide(ride)).toBe(bytes);
});

test("reserved path segments are refused even in a batch that removes them", () => {
    for (const key of ["__proto__", "constructor", "prototype"]) {
        expect(() => applyOps(ride, [
            { p: ["initial", key], oi: { value: 0 } },
            { p: ["initial", key, "value"], od: 0, oi: 1 },
            { p: ["initial", key], od: { value: 1 } },
        ])).toThrow(`reserved path segment ${key}`);
        expect(() => applyOps(ride, [{ p: [key, "value"], oi: 0 }])).toThrow(`reserved path segment ${key}`);
    }
    expect(saveRide(ride)).toBe(bytes);
});

test("shared input objects are copied as independent JSON values so undo is not stale", () => {
    const shape = { id: "linear", params: null } as const;
    const shared = { ...ride, transitions: ride.transitions.map(entry => ({ ...entry, shape })) };
    const edit: RideOp = { p: ["transitions", 0, "shape", "id"], od: "linear", oi: "smoothstep" };
    const { document } = roundTrip([{ p: [], od: ride, oi: shared }, edit]);
    expect(document.transitions.map(entry => entry.shape.id)).toEqual(["smoothstep", "linear"]);
    const editedInput = applyOps(shared, [edit]);
    expect(editedInput.document.transitions.map(entry => entry.shape.id)).toEqual(["smoothstep", "linear"]);
    expect(shape.id).toBe("linear");
});

test("stale values, bad paths and invalid results refuse the whole batch for distinct reasons", () => {
    const prefix: RideOp = { p: ["initial", "speed"], od: ride.initial.speed, oi: 8 };
    const { transitions } = ride;
    const appended = { ...transitions.at(-1)!, lane: "yaw", quantity: "lateralG", start: 600, end: 650 };
    const cases: [RideOp, string][] = [
        // A misspelled component must not leave a delete behind.
        [{ p: ["initialLanes", "yaw"], od: ride.initialLanes.yaw, o1: { quantity: "lateralG", value: 1 } } as never, "op 1: invalid op shape"],
        [{ p: ["initial", "speed"], od: 8, oi: 9, li: 1 } as never, "op 1: invalid op shape"],
        [{ p: ["initial", "speed"] } as never, "op 1: invalid op shape"],
        [null as never, "op 1: invalid op shape"],
        // An old list value with extra entries is stale, not a prefix match.
        [{ p: ["transitions"], od: [...transitions, transitions[0]], oi: transitions.slice(0, 1) }, "op 1: stale old value"],
        // An insert past the end would land at another index than its inverse names.
        [{ p: ["transitions", transitions.length + 1], li: appended }, "op 1: bad path"],
        [{ p: ["initial", "speed"], od: ride.initial.speed, oi: 9 }, "op 1: stale old value"],
        [{ p: ["initial", "speed"], oi: 9 }, "op 1: stale old value"],
        [{ p: ["transitions", 0], ld: null }, "op 1: stale old value"],
        [{ p: ["initial", "missing", "value"], oi: 1 }, "op 1: bad path"],
        [{ p: ["transitions", "0"], ld: ride.transitions[0] }, "op 1: bad path"],
        [{ p: ["length"], od: ride.length, oi: 0 }, "invalid result: ride document length"],
        [{ p: ["version"], od: 5, oi: 4 }, "invalid result: ride document version"],
    ];
    for (const [op, reason] of cases) {
        expect(() => applyOps(ride, [prefix, op])).toThrow(reason);
        expect(saveRide(ride)).toBe(bytes);
    }
});
