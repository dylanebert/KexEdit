import { beforeAll, describe, expect, test } from "bun:test";
import { load, rows, targets, utf8, type Run } from "./authoring-target";
import { check } from "./compare";
import { rawCases, read, type Reply, type Verb } from "./edit-raw-input";
import { units } from "./encode-json";
import { bytes } from "./save-target";

type Pin = { name: string; reply: Reply; restored?: string };
const source = await read("edit-batch-ride.kex");
const batchCases = (await read("edit-batch-cases.jsonl")).trimEnd().split("\n").map(line => ({
    name: JSON.parse(line).name as string, ride: source, verb: "apply" as const,
    // Preserve the number spelling in the component array.
    ops: line.slice(line.indexOf('"ops":') + '"ops":'.length, -1),
}));
const batchPins: Pin[] = (await rows<{ name: string } & (
    { edited: string; inverseText: string; restored: string } | { error: string; unchanged: string }
)>("edit-batch-reference.jsonl")).map(pin => "error" in pin
    ? { name: pin.name, reply: { error: units(pin.error), unchanged: pin.unchanged } }
    : { name: pin.name, reply: { edited: pin.edited, inverse: pin.inverseText }, restored: pin.restored });
const rawInputs = await rawCases();
const inputs = [...batchCases, ...rawInputs];
const rawPins = await rows<Pin>("edit-raw-reference.jsonl");
check("edit pins", "case names", inputs.map(input => input.name), [...batchPins, ...rawPins].map(pin => pin.name));
const pins = [...batchPins, ...rawPins.map((pin, i) => {
    // Keep the pinned refusal and unchanged ride; only parser wording differs.
    const location = rawInputs[i].syntaxLocation;
    if (!location) return pin;
    if (!("error" in pin.reply) || pin.reply.unchanged === undefined) {
        throw new Error(`${pin.name}: expected a pinned refusal with unchanged ride`);
    }
    const [line, column] = location;
    return { ...pin, reply: { ...pin.reply, error: units(`ops: malformed JSON at line ${line}, column ${column}`) } };
})];

function invoke(run: Run, id: string, verb: Verb, ride: string, ops: string): Reply {
    return JSON.parse(utf8.decode(run(id, bytes.encode(JSON.stringify([verb, ride, ops])))));
}

function compareReply(id: string, actual: Reply, expected: Reply) {
    if ("error" in expected && "error" in actual) {
        // Check the refusal payload separately so a diagnostic mismatch cannot hide an edit.
        const { error: got, ...actualPayload } = actual;
        const { error: want, ...expectedPayload } = expected;
        check(id, "refusal payload", actualPayload, expectedPayload);
        const diagnostic = (units: number[]) => units.map(unit => String.fromCharCode(unit)).join("");
        check(id, "diagnostic", diagnostic(got), diagnostic(want));
    }
    if ("edited" in expected && expected.inverse !== undefined) {
        if (!("edited" in actual) || typeof actual.inverse !== "string") {
            check(id, "apply reply", actual, expected);
            return;
        }
        check(id, "edited", actual.edited, expected.edited);
        // Localize semantic mismatches before checking exact serialized text.
        check(id, "inverse", JSON.parse(actual.inverse), JSON.parse(expected.inverse));
    }
    check(id, "reply", actual, expected);
}

for (const target of targets) describe(target, () => {
    let run: Run;
    beforeAll(async () => { run = await load(target, "edit_ride"); }, 60_000);

    test("inverse perturbation", () => {
        const i = inputs.findIndex(input => input.name === "unmarked v5 upgrade");
        const { name, ride, ops, verb } = inputs[i];
        const id = `${target} ${name}`;
        const reply = invoke(run, id, verb, ride, ops);
        compareReply(id, reply, pins[i].reply);
        if (!("edited" in reply) || reply.inverse === undefined) throw new Error(`${id}: missing inverse`);
        const perturbed = { ...reply, inverse: reply.inverse.replace("-0", "0") };
        expect(() => compareReply(id, perturbed, pins[i].reply)).toThrow(`${id} inverse.0.oi.0: expected -0, got 0`);
    });

    for (const [{ name, ride, ops, verb }, pin] of inputs.map((input, i) => [input, pins[i]] as const)) {
        test(name, () => {
            const id = `${target} ${name}`;
            const reply = invoke(run, id, verb, ride, ops);
            compareReply(id, reply, pin.reply);
            if (pin.restored !== undefined) {
                if (!("edited" in reply) || reply.inverse === undefined) throw new Error(`${id}: missing inverse`);
                const undoId = `${id} undo`;
                const undo = invoke(run, undoId, "undo", reply.edited, reply.inverse);
                compareReply(undoId, undo, { edited: pin.restored });
            }
        });
    }
});
