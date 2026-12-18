import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const cases = ["short-full", "short-edited-full", "short-incremental", "long-full",
    "long-edited-full", "long-incremental", "long-direct"];
const [artifact, mode, name] = process.argv.slice(2);
const module = new WebAssembly.Module(readFileSync(artifact));
assert.deepEqual(WebAssembly.Module.imports(module), [], "release WASM must be standalone");
const wasm = new WebAssembly.Instance(module).exports as {
    memory: WebAssembly.Memory;
    init(): void;
    verify(noOp: number): void;
    setup(index: number): void;
    step(side: number): void;
    finish(index: number): void;
    diagnostic(): bigint;
};
wasm.init();
try {
    if (mode === "check" || mode === "check-no-op") {
        wasm.verify(Number(mode === "check-no-op"));
    } else {
        const index = cases.indexOf(name);
        assert(mode === "sample" && index >= 0, "expected check, check-no-op or sample CASE");
        wasm.setup(index);
        const start = performance.now();
        wasm.step(1);
        const elapsedMs = performance.now() - start;
        wasm.finish(index);
        console.log(JSON.stringify({ target: "wasm", case: name, count: 1, elapsedMs }));
    }
} catch (cause) {
    const packed = BigInt.asUintN(64, wasm.diagnostic());
    const ptr = Number(packed & 0xffffffffn), len = Number(packed >> 32n);
    if (!len) throw cause;
    throw new Error(new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, ptr, len)), { cause });
}
