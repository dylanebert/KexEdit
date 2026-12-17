import { expect, test } from "bun:test";
import { openSavedRide, saveRide } from "./document";

const bytes = await Bun.file(`${import.meta.dir}/first-drop.ride.json`).text();

function reverseMembers(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(reverseMembers);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).reverse().map(([key, member]) => [key, reverseMembers(member)]));
}

test("saved lanes round trip in schema order without storing samples", () => {
    expect(saveRide(openSavedRide(bytes))).toBe(bytes);
    expect(saveRide(openSavedRide(JSON.stringify(reverseMembers(JSON.parse(bytes)))))).toBe(bytes);
});

test("permuted transitions save in tick order with ties in lane order", () => {
    const doc = JSON.parse(bytes);
    const [first, second] = doc.transitions;
    const roll = { ...first, lane: "roll", quantity: "rollRadPerSecond", to: 0 };
    const canonical = `${JSON.stringify({ ...doc, transitions: [first, roll, second] }, null, 2)}\n`;
    expect(saveRide(openSavedRide(JSON.stringify({ ...doc, transitions: [second, roll, first] })))).toBe(canonical);
});

test("rejects duplicate members at their decoded path even in legacy rides", async () => {
    const duplicate = bytes.replace('"id": "bezier"', '"id": "linear", "\\u0069d": "bezier"');
    expect(() => openSavedRide(duplicate)).toThrow('ride document transitions[0].shape.id: duplicate JSON member');
    const legacy = await Bun.file(`${import.meta.dir}/geometric-handoff.ride.json`).text();
    expect(() => openSavedRide(legacy.replace('"version": 4', '"version": 0, "version": 4')))
        .toThrow('root.version: duplicate JSON member');
});

// Replace one member at a time, retaining the real fixture everywhere else.
const malformed: [string, string, string][] = [
    ['"version": 5', '"version": 7', 'version: unsupported version; expected 1, 2, 3, 4, 5 or 6'],
    ['"initial": {', '"initial": {"distance": 0,', 'initial.distance: unknown member'],
    ['"mass": 500', '"mass": 0', 'constants.mass: expected a positive number'],
    ['"length": 650', '"length": 0', 'length: expected a positive tick length'],
    ['"initialLanes": {', '"initialLanes": {"bank": {},', 'initialLanes.bank: unknown member'],
    ['"quantity": "normalG"', '"quantity": "yawRad"', 'initialLanes.pitch.quantity: expected normalG'],
    ['"value": 0.42075552171913877', '"value": 1e400', 'initialLanes.pitch.value: expected a finite number'],
    ['"lane": "pitch"', '"lane": "bank"', 'transitions[0].lane: expected pitch, yaw, roll, speed'],
    ['"lane": "pitch",\n      "quantity": "normalG"', '"lane": "pitch",\n      "quantity": "pitchRad"',
        'transitions[0].quantity: unsupported handoff from normalG to pitchRad'],
    ['"start": 0', '"start": -1', 'transitions[0].start: expected a nonnegative safe integer tick'],
    ['"end": 650', '"end": 651', 'transitions[1].end: expected end after start and at most length'],
    ['"start": 325', '"start": 324', 'transitions[1].start: overlapping transitions in the same lane'],
    ['"to": -0.2497659112738484', '"to": null', 'transitions[0].to: expected a finite number'],
    ['"shape": {', '"shape": {"from": 0,', 'transitions[0].shape.from: unknown member'],
    ['"id": "bezier"', '"id": "constructor"', 'transitions[0].shape.id: expected a built-in shape'],
    ['2.1056031633421624', '1e400', 'transitions[0].shape.params[0]: expected a finite number'],
    ['"id": "bezier"', '"id": "linear"', 'transitions[0].shape.params: expected null for linear'],
    ['"kind": "free"', '"kind": "coast"', 'energy.kind: expected driven or free'],
];

test.each(malformed)("rejects malformed %s → %s", (before, after, message) => {
    const input = bytes.replace(before, after);
    expect(input).not.toBe(bytes);
    expect(() => openSavedRide(input)).toThrow(`ride document ${message}`);
});

test("rejects non-array transitions", () => {
    expect(() => openSavedRide(JSON.stringify({ ...JSON.parse(bytes), transitions: {} })))
        .toThrow("ride document transitions: expected an array");
});
