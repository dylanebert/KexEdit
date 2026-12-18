import { test } from "bun:test";
import assert from "node:assert/strict";
import { POSE_FLOATS } from "../../src/path/path";
import { createRide } from "../../src/trajectory/execution";
import { constants } from "../../src/trajectory/fixtures.fixture";
import { KERNEL_MAX_MEMORY, KERNEL_WASM_BASE64 } from "../../src/trajectory/kernel.wasm";
import { TICK_FLOATS } from "../../src/trajectory/trajectory";

const page = 65536;
const ceiling = 268435456;
const heap = 1049152; // Inventory pin, built with the browser's shared-memory flags.

test("browser release keeps the pinned shared-memory ABI", () => {
    const module = new WebAssembly.Module(Buffer.from(KERNEL_WASM_BASE64, "base64"));
    assert.deepEqual(WebAssembly.Module.imports(module), [{ module: "env", name: "memory", kind: "memory" }]);
    assert.deepEqual(WebAssembly.Module.exports(module).sort((a, b) => a.name.localeCompare(b.name)), [
        { name: "__heap_base", kind: "global" },
        ...["boundaryFloats", "march", "resample", "resamplePrepare", "setLayout"].map(name => ({ name, kind: "function" })),
    ]);
    assert.equal(KERNEL_MAX_MEMORY, ceiling);
    const instantiate = (maximum: number, shared: boolean) => new WebAssembly.Instance(module, {
        env: { memory: new WebAssembly.Memory({ initial: 128, maximum, shared }) },
    });
    assert.throws(() => instantiate(ceiling / page, false), WebAssembly.LinkError);
    assert.throws(() => instantiate(ceiling / page + 1, true), WebAssembly.LinkError);
    const { __heap_base, boundaryFloats } = instantiate(ceiling / page, true).exports;
    assert.equal((__heap_base as WebAssembly.Global).value, heap);
    assert.equal((boundaryFloats as () => number)(), 9);
});

test("browser resampling accepts the last pose slot and refuses one more", () => {
    const ride = createRide({ ticks: 1, poses: 1, chunk: 3, spacing: 0.5, rate: 1, constants });
    const solve = (speed: number) => {
        ride.setInitial({ position: [0, 0, 0], rotation: [0, 0, 0, 1], speed, distance: 0 });
        ride.setInputs([{ omega: [0, 0, 0], a: 0 }]);
        ride.pass();
    };
    solve(1);
    const { header, poses } = ride.path().path;
    assert.deepEqual(header, { version: 1, count: 3, spacing: 0.5, length: 1, aux: [] });
    assert.equal(poses.buffer, ride.memory.buffer);
    assert.deepEqual(Array.from(poses, x => x === 0 ? 0 : x), [0, 0, 0, 0, 0, 0, 0, 1,
        0, 0, -0.5, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 1]);
    assert.throws(() => solve(1.5), { message: "ride capacity: 4 poses exceed 3" });
});

test("browser ride allocation accepts exactly 256 MiB and rejects one pose slot over", () => {
    // A one-tick chunk makes each added pose slot cost only the two pose rows.
    // Twelve tick chunks align the fixed regions so the last slot ends on the ceiling.
    const ticks = 12;
    const fixed = heap + ticks * (32 + TICK_FLOATS * 4 + 72 + 8 + 4) + 16;
    const slot = 2 * POSE_FLOATS * 4;
    const poses = (ceiling - fixed) / slot;
    assert(Number.isInteger(poses));
    const options = { ticks, poses, chunk: 1, rate: 1, constants };
    assert.equal(createRide(options).memory.buffer.byteLength, ceiling);
    assert.throws(() => createRide({ ...options, poses: poses + 1 }), {
        message: `ride capacity: ${ceiling + slot} bytes exceeds the kernel's ${ceiling}`,
    });
});
