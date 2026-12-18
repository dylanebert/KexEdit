import { beforeAll, test } from "bun:test";
import assert from "node:assert/strict";
import { KERNEL_WASM_BASE64, KERNEL_MAX_MEMORY } from "../../src/trajectory/kernel.wasm";
import { cases } from "./motion-execution-cases";
import { compareExecution, pins } from "./motion-execution-native";
import { buildNative, kernel } from "./motion-source-native";

let binary: string;
beforeAll(() => {
    assert.deepEqual([...pins.keys()], Object.keys(cases), "motion execution fixture coverage");
    binary = buildNative(kernel);
});

for (const id of Object.keys(cases)) test(`native motion execution: ${id}`, () => compareExecution(binary, id));

test("the shipped module has the pinned capacity heap base", () => {
    const wasm = Buffer.from(KERNEL_WASM_BASE64, "base64");
    const memory = new WebAssembly.Memory({ initial: 128, maximum: KERNEL_MAX_MEMORY / 65536, shared: true });
    const { __heap_base } = new WebAssembly.Instance(new WebAssembly.Module(wasm), { env: { memory } }).exports;
    assert.equal((__heap_base as WebAssembly.Global).value, 1049152);
});
