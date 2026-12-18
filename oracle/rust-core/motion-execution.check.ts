import { beforeAll, test } from "bun:test";
import assert from "node:assert/strict";
import { readPath } from "../../src/path/path";
import { KERNEL_WASM_BASE64, KERNEL_MAX_MEMORY } from "../../src/trajectory/kernel.wasm";
import { cases } from "./motion-execution-cases";
import { motionTests } from "./motion-analytic";
import { decodeMotion } from "./motion-decode";
import { compareExecution, corpus, pins } from "./motion-execution-target";
import { sources } from "./motion-source-cases";
import { buildNative, buildWasm, kernel, runNative, type Target } from "./motion-target";

const targets: Record<string, Target> = {};
beforeAll(async () => {
    assert.deepEqual([...pins.keys()], Object.keys(cases), "motion execution fixture coverage");
    const binary = buildNative(kernel, true);
    targets.native = (id, source, edits) => runNative(binary, id, source, edits);
    targets.wasm = await buildWasm(kernel);
}, 30_000);

for (const target of ["native", "wasm"]) {
    for (const id of Object.keys(corpus)) test(`${target} motion: ${id}`, () => compareExecution(targets[target], target, id));
    motionTests(decodeMotion((...args) => targets[target](...args), target), `${target} motion: `);
}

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
        for (const [target, run] of Object.entries(targets)) {
            assert.deepEqual(run(`spacing ${spacing}`, { ...sources.precision, spacing }, []),
                [`error ${diagnostic}`], `${target}: refuse without returning an execution or poses`);
        }
    });
}

test("the shipped module has the pinned capacity heap base", () => {
    const wasm = Buffer.from(KERNEL_WASM_BASE64, "base64");
    const memory = new WebAssembly.Memory({ initial: 128, maximum: KERNEL_MAX_MEMORY / 65536, shared: true });
    const { __heap_base } = new WebAssembly.Instance(new WebAssembly.Module(wasm), { env: { memory } }).exports;
    assert.equal((__heap_base as WebAssembly.Global).value, 1049152);
});
