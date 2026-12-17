import { beforeAll, expect, test } from "bun:test";
import { check } from "./compare";
import { load, rows, targets, utf8, type Run } from "./authoring-target";
import { envelopeBytes, type Input } from "./file-envelope-input";

type Wire = null | boolean | ["number", string] | ["string", number[]] |
    ["array", Wire[]] | ["object", [number[], Wire][]];
type Result = ["ok", number, number, Wire] | ["error", number[]];
const utf16 = (units: number[]) => String.fromCharCode(...units);
const bits = new DataView(new ArrayBuffer(8));
function field(wire: Wire): unknown {
    if (wire === null || typeof wire === "boolean") return wire;
    switch (wire[0]) {
        case "number":
            bits.setBigUint64(0, BigInt(`0x${wire[1]}`));
            return bits.getFloat64(0);
        case "string": return utf16(wire[1]);
        case "array": return wire[1].map(field);
        case "object": return Object.fromEntries(wire[1].map(([key, value]) => [utf16(key), field(value)]));
    }
}

function compare(id: string, output: Uint8Array, expected: Result) {
    // Only the Rust reply is parsed here, not the authored document.
    const actual: Result = JSON.parse(utf8.decode(output));
    check(id, "verdict", actual[0], expected[0]);
    if (actual[0] === "ok" && expected[0] === "ok") {
        check(id, "file revision", actual[1], expected[1]);
        check(id, "motion version", actual[2], expected[2]);
        check(id, "fields", field(actual[3]), field(expected[3]));
        // Also reject a reply whose encoding was normalized by the field view.
        check(id, "field encoding", actual[3], expected[3]);
    } else if (actual[0] === "error" && expected[0] === "error") {
        check(id, "diagnostic", utf16(actual[1]), utf16(expected[1]));
    }
}

const cases = await rows<[string, Input]>("file-envelope-cases.jsonl");
const reference = await rows<[string, Result]>("file-envelope-reference.jsonl");
check("release envelope", "pinned case names", cases.map(([name]) => name), reference.map(([name]) => name));
const pin = new Map(reference);

for (const target of targets) {
    let run: Run;
    beforeAll(async () => { run = await load(target, "decode_envelope"); }, 60_000);

    test(`${target}: sign perturbation`, async () => {
        const name = "signed zero field", id = `${target} ${name}`;
        const input = cases.find(([key]) => key === name)![1];
        if (typeof input !== "string") throw new Error(`${id}: expected inline JSON text`);
        const expected = pin.get(name)!;
        compare(id, run(id, await envelopeBytes(input)), expected);
        const changed = run(id, await envelopeBytes(input.replace("-0", "0")));
        expect(() => compare(id, changed, expected)).toThrow(`${id} fields.sample: expected -0, got 0`);
    });

    for (const [name, input] of cases) test(`${target}: ${name}`, async () => {
        const id = `${target} ${name}`;
        compare(id, run(id, await envelopeBytes(input)), pin.get(name)!);
    });
}
