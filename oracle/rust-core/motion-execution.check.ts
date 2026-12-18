import { beforeAll, test } from "bun:test";
import assert from "node:assert/strict";
import { readPath } from "../../src/path/path";
import { KERNEL_WASM_BASE64, KERNEL_MAX_MEMORY } from "../../src/trajectory/kernel.wasm";
import { cases } from "./motion-execution-cases";
import { compareExecution, pins } from "./motion-execution-native";
import { sources } from "./motion-source-cases";
import { buildNative, kernel, runNative } from "./motion-source-native";

let binary: string;
beforeAll(() => {
    assert.deepEqual([...pins.keys()], Object.keys(cases), "motion execution fixture coverage");
    binary = buildNative(kernel);
}, 30_000);

for (const id of Object.keys(cases)) test(`native motion execution: ${id}`, () => compareExecution(binary, id));

for (const [spacing, expectedCount] of [[-0.05, -2], [-0.1, 0], [-0.2, 1]]) {
    test(`negative spacing ${spacing}: validate the pinned header without resampling`, () => {
        // Use the packed travel from the browser pin, not from the Rust march.
        // Never invoke evaluateRide on this fixture: a negative count can trap in WASM.
        const lengthWord = pins.get("precision")![1].split(" ")[5];
        const length = Buffer.from(lengthWord, "hex").readDoubleBE();
        const count = Math.ceil(length / spacing) + 1;
        assert.equal(count, expectedCount, "would-be path pose count");
        const header = { version: 1, count, spacing, length, aux: [] };
        let diagnostic: string | undefined;
        assert.throws(() => readPath({ header, poses: new Float32Array() }), (error: Error) => {
            diagnostic = error.message;
            return error.message === (count < 0
                ? `path count: expected a non-negative integer, got ${count}`
                : `path spacing: expected > 0, got ${spacing}`);
        });
        assert.deepEqual(runNative(binary, `spacing ${spacing}`, { ...sources.precision, spacing }, []),
            [`error ${diagnostic}`], "Rust must refuse without returning an execution or poses");
    });
}

test("the shipped module has the pinned capacity heap base", () => {
    const wasm = Buffer.from(KERNEL_WASM_BASE64, "base64");
    const memory = new WebAssembly.Memory({ initial: 128, maximum: KERNEL_MAX_MEMORY / 65536, shared: true });
    const { __heap_base } = new WebAssembly.Instance(new WebAssembly.Module(wasm), { env: { memory } }).exports;
    assert.equal((__heap_base as WebAssembly.Global).value, 1049152);
});
