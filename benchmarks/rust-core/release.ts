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
        assert((mode === "sample" || mode === "measure") && index >= 0,
            "expected check, check-no-op, sample CASE or measure CASE");
        wasm.setup(index);
        const timed = (side: number) => {
            const start = performance.now();
            wasm.step(side);
            const elapsedMs = performance.now() - start;
            wasm.finish(index);
            return elapsedMs;
        };
        if (mode === "sample") {
            console.log(JSON.stringify({ target: "wasm", case: name, count: 1, elapsedMs: timed(1) }));
        } else {
            const warmup = 60, count = 240;
            for (let i = 0; i < warmup; i++) timed(1 - i % 2);
            const samples: number[] = [];
            const start = performance.now();
            for (let i = 0; i < count; i++) samples.push(timed(1 - i % 2));
            const batchMs = performance.now() - start;
            samples.sort((a, b) => a - b);
            console.log(JSON.stringify({
                target: "wasm", name, warmup, count,
                p50Ms: samples[Math.ceil(0.50 * count) - 1],
                p95Ms: samples[Math.ceil(0.95 * count) - 1],
                opsPerSec: count * 1000 / batchMs,
                peakRssKiB: process.resourceUsage().maxRSS,
                linearMemoryBytes: wasm.memory.buffer.byteLength,
            }));
        }
    }
} catch (cause) {
    const packed = BigInt.asUintN(64, wasm.diagnostic());
    const ptr = Number(packed & 0xffffffffn), len = Number(packed >> 32n);
    if (!len) throw cause;
    throw new Error(new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, ptr, len)), { cause });
}
