import { test } from "bun:test";
import assert from "node:assert/strict";
import { loadPolicyTransfers, targets } from "./policy-targets";

const mutant = process.env.KEXEDIT_PATH_MUTANT;
const fields = ["generation", "version", "count", "spacing", "length", "lanes"];
const poseFields = ["x", "y", "z", "reserved", "qx", "qy", "qz", "qw"];
const split = (line: string) => line.split("\t");
const rows = (text: string) => text.trimEnd().split("\n");

function comparePath(id: string, actual: string[], expected: string[]) {
    assert.equal(actual.length, 7, `${id}: read field count`);
    for (const [i, field] of fields.entries()) assert.equal(actual[i], expected[i], `${id}: ${field}`);
    assert.equal(actual[6].length, Number(actual[2]) * 64, `${id}: packed byte count`);
    assert.equal(actual[6].length, expected[6].length, `${id}: expected packed byte count`);
    for (let i = 0; i < actual[6].length; i += 8) {
        const pose = Math.floor(i / 64), field = poseFields[(i / 8) % 8];
        assert.equal(actual[6].slice(i, i + 8), expected[6].slice(i, i + 8), `${id}: pose ${pose} ${field} (little endian)`);
    }
}

function runSequence(pathSequence: Awaited<ReturnType<typeof loadPolicyTransfers<"pathSequence">>>["pathSequence"],
    config: string, cases: string, label: string) {
    const script = new TextEncoder().encode(`${config}\n${cases}`);
    const input = new Float64Array(Math.ceil(script.length / 8));
    new Uint8Array(input.buffer).set(script);
    const output = new Uint8Array(32_768);
    const size = pathSequence(input, script.length, Float64Array.of(output.length), output);
    assert.ok(size > 0 && size <= output.length, `${label}: transcript length ${size}`);
    return new TextDecoder("utf-8", { fatal: true }).decode(output.subarray(0, size));
}

const transcripts = new Map<string, string>();
for (const target of targets) {
    let producer: ReturnType<typeof loadPolicyTransfers<"pathSequence">> | undefined;
    for (const fixture of ["pass", "dirty"] as const) test(`release path ${target} ${fixture}`, async () => {
        const { pathSequence } = await (producer ??= loadPolicyTransfers(target, ["pathSequence"], { mutant, offline: true }));
        const cases = await Bun.file(`${import.meta.dir}/path-${fixture}-cases.tsv`).text();
        const pins = rows(await Bun.file(`${import.meta.dir}/path-${fixture}-reference.tsv`).text());
        const config = fixture === "pass" ? "8\t4\tx" : "16\t24\tdistance";
        const label = `${target} ${fixture}`;
        const text = runSequence(pathSequence, config, cases, label);
        const actual = rows(text), operations = rows(cases);
        assert.equal(actual.length, operations.length, `${label}: result count`);
        assert.equal(pins.length, operations.length, `${label}: pin count`);
        let last: string[] | undefined;
        for (const [i, line] of operations.entries()) {
            const [name, op] = split(line);
            const id = `${label} ${name}`;
            const [pinName, ...pin] = split(pins[i]);
            const [head, read, freshPass, freshRead] = actual[i].split("|");
            const [actualName, ...result] = split(head);
            assert.equal(pinName, name, `${id}: pin operation`);
            assert.equal(actualName, name, `${id}: operation`);
            if (op === "march") {
                assert.deepEqual(result, pin, `${id}: standalone march restart`);
                comparePath(`${id}: retained after march`, split(read), last!);
            } else if (op === "read" && last) {
                comparePath(`${id}: retained/readback`, result, last);
                if (fixture === "pass") comparePath(`${id}: pin`, result, pin);
                else if (name === "retained") {
                    const [generation, count, length, bytes] = pin;
                    comparePath(`${id}: pin`, result, [generation, "1", count, "0.5", length, "[]", bytes]);
                } else {
                    assert.deepEqual(pin, ["path count: expected a non-negative integer, got NaN"], `${id}: pin exception`);
                }
            } else if (op === "pass" && /^\d+$/.test(pin[0]) && name !== "indeterminate") {
                const [generation, restart, start, end, count, length, bytes] = pin;
                // The pinned adapter loses pending dirty work after a separate march or failed pass.
                // It also publishes an unreadable generation on indeterminate travel.
                const expected = fixture === "pass" ? [generation, "0", "0", "1"]
                    : name === "separate" || name === "recovery" ? [generation, restart, "1", end]
                    : name === "restore" ? ["9", restart, start, "4"] : pin.slice(0, 4);
                assert.deepEqual(result, expected, `${id}: generation, restart, dirty start/end`);
                const current = split(read);
                assert.equal(current[0], result[0], `${id}: read generation`);
                if (fixture === "dirty") comparePath(`${id}: pin`, current, [result[0], "1", count, "0.5", length, "[]", bytes]);
                const fresh = split(freshRead);
                assert.deepEqual(split(freshPass), ["1", "0", "0", String(Math.ceil(Number(current[2]) / 4))], `${id}: fresh pass metadata`);
                comparePath(`${id}: fresh`, fresh, ["1", ...current.slice(1)]);
                const oldBytes = last?.[6] ?? "", newBytes = current[6];
                let firstChange: number | undefined;
                for (let offset = 0; offset < Math.max(oldBytes.length, newBytes.length); offset += 64) {
                    if (oldBytes.slice(offset, offset + 64) === newBytes.slice(offset, offset + 64)) continue;
                    const pose = offset / 64, chunk = Math.floor(pose / 4);
                    firstChange ??= pose;
                    assert.ok(chunk >= Number(result[2]) && chunk < Number(result[3]), `${id}: first uncovered pose ${pose} (chunk ${chunk})`);
                }
                if (name === "separate" || (fixture === "dirty" && name === "recovery")) {
                    assert.equal(firstChange, 5, `${id}: first changed pose`);
                    assert.ok(Math.floor(firstChange! / 4) < Number(start), `${id}: pin misses changed pose`);
                }
                if (name === "restore") assert.deepEqual([generation, end], ["10", "NaN"], `${id}: pin exception`);
                last = current;
            } else {
                if (name === "indeterminate") {
                    assert.deepEqual(pin, ["9", "0", "0", "NaN", "path count: expected a non-negative integer, got NaN"], `${id}: pin exception`);
                }
                assert.deepEqual(result, name === "indeterminate" ? ["ride resample: invalid distance"] : pin, `${id}: diagnostic/status`);
                assert.equal(read, undefined, `${id}: unexpected publication`);
            }
        }
        // Both releases must agree on these fixtures (not a cross-platform ABI promise).
        const other = transcripts.get(fixture);
        if (other !== undefined) assert.equal(text, other, `${label}: release transcript parity`);
        else transcripts.set(fixture, text);
    }, 60_000);
    test(`release path ${target} read`, async () => {
        const { pathSequence } = await (producer ??= loadPolicyTransfers(target, ["pathSequence"], { mutant, offline: true }));
        const cases = await Bun.file(`${import.meta.dir}/path-read-cases.tsv`).text();
        const pins = rows(await Bun.file(`${import.meta.dir}/path-read-reference.tsv`).text());
        const label = `${target} read`;
        const actual = rows(runSequence(pathSequence, "8\t8\tx", cases, label));
        assert.equal(actual.length, pins.length, `${label}: result count`);
        for (const [i, line] of pins.entries()) {
            const [name, ...expected] = split(line);
            const [operation, ...result] = split(actual[i]);
            const id = `${label} ${name}`;
            assert.equal(operation, name, `${id}: operation`);
            if (expected.length === 7) comparePath(id, result, expected);
            else assert.deepEqual(result, expected, `${id}: result`);
        }
    }, 60_000);
}
