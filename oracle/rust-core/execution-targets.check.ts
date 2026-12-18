import { test } from "bun:test";
import assert from "node:assert/strict";
import { constants } from "../../src/trajectory/fixtures.fixture";
import { END_REASONS, readTrajectory, TICK_BYTES } from "../../src/trajectory/trajectory";
import { loadPolicyTransfers, targets } from "./policy-targets";
import pinnedViews from "./execution-views-reference.json";

const lifecycle = (await Bun.file(new URL("execution-lifecycle-reference.jsonl", import.meta.url)).text())
    .trimEnd().split("\n").flatMap((line) => {
        const [name, words]: [string, number[]] = JSON.parse(line);
        // Preserve the captured stale endpoint; qualify the documented Rust repair.
        if (name === "append exact fit" || name === "first march") words[3] = words[1] - 1;
        return words;
    });
const mutant = process.env.KEXEDIT_EXECUTION_MUTANT;
const fixtures = [
    { name: "boundary", row: 2047, header: [1, 5001, 100, 5000, 0], work: [1, 3976, 5000] },
    { name: "late", row: 3500, header: [1, 5001, 100, 5000, 0], work: [3, 1928, 5000] },
    { name: "exact-fit append", row: 6, header: [1, 8, 100, 7, 1], work: [0, 7, 6] },
];

const guards = [
    ["empty before gap", "ride inputs: expected at least one row"],
    ["gap before capacity", "ride inputs: row 7 leaves a gap after 6"],
    ["capacity at append", "ride capacity: 9 ticks exceed 8"],
    ["capacity at zero", "ride capacity: 9 ticks exceed 8"],
    ["fractional endpoint", "ride inputs: endTick 0.5 does not match count 2"],
    ["endpoint before empty replacement", "ride inputs: endTick 1 does not match count 1"],
    ["endpoint before oversized replacement", "ride inputs: endTick 7 does not match count 9"],
    ["empty replacement clears rows", "ride inputs: expected at least one row"],
    ["oversized replacement clears rows", "ride capacity: 9 ticks exceed 8"],
    ["NaN endpoint", "ride inputs: endTick NaN does not match count 2"],
    ["infinite endpoint", "ride inputs: endTick Infinity does not match count 2"],
    ["raw packed overflow vs validation", "trajectory speed: tick 0 float 8 is Infinity"],
];

// Pinned layout: 1049152 heap + 110664 bytes per tick chunk + 65536
// per pose chunk (two buffers) + 16 control. The exact page fit uses
// 268415640 bytes before page rounding. One more pose chunk exceeds it.
const capacity = [
    ["logical exact page fit", 1, 2087935, "1024 ticks, 4175872 poses"],
    ["logical first excess pose chunk", 1, 2087935.5, "ride capacity: 268481176 bytes exceeds the kernel's 268435456"],
    ["last stationary tick fit", 2472959, 0, "2472960 ticks, 1024 poses"],
    ["last authored tick fit with two pose chunks", 2472959, 1023, "2472960 ticks, 2048 poses"],
    ["third pose chunk at last authored tick", 2472959, 1023.5, "ride capacity: 268499336 bytes exceeds the kernel's 268435456"],
    ["first excess authored tick", 2472960, 0, "ride capacity: 268478928 bytes exceeds the kernel's 268435456"],
] as const;

for (const target of targets) {
    const symbols = ["executionRestart", "executionGuard"] as const;
    let producer: ReturnType<typeof loadPolicyTransfers<typeof symbols[number]>> | undefined;
    const load = () => producer ??= loadPolicyTransfers(target, symbols, { mutant, offline: true });
    async function guard(name: string, index: number, source: number[], expected: string) {
        const { executionGuard } = await load();
        const message = new Uint8Array(256);
        const length = executionGuard(Float64Array.from(source), index, new Float64Array(0), message);
        const actual = new TextDecoder().decode(message.subarray(0, length));
        assert.equal(actual, expected, `${target} ${name}: ${actual}`);
    }
    const views: Partial<Record<string, number[]>> = pinnedViews;
    guards.forEach(([name, expected], index) => test(`${target} execution guard ${name}`,
        () => guard(name, index, views[name] ?? [], expected), 30_000));
    test(`${target} execution valid shrink before march`,
        () => guard("valid shrink before march", 13, pinnedViews["valid shrink before march"], "ok"), 30_000);
    test(`${target} execution raw view lifecycle`,
        () => guard("raw view lifecycle", 14, [lifecycle.length, ...lifecycle], "ok"), 30_000);
    for (const [name, length, travel, expected] of capacity) test(`${target} execution capacity ${name}`,
        () => guard(name, 12, [length, travel], expected), 30_000);
    for (const fixture of fixtures) test(`${target} execution ${fixture.name}`, async () => {
        const { executionRestart } = await load();
        const id = `${target} ${fixture.name}`;
        const result = new Float64Array(8 + 8 * TICK_BYTES / 8);
        const diagnostic = new Uint8Array(256);
        const length = executionRestart(new Float64Array(0), fixture.row, result, diagnostic);
        assert.equal(length, 0, `${id}: ${new TextDecoder().decode(diagnostic.subarray(0, length))}`);
        assert.deepEqual([...result.subarray(0, 5)], fixture.header, `${id}: version, count, rate, endTick, reason`);
        assert.deepEqual([...result.subarray(5, 8)], fixture.work, `${id}: restart chunk, edited steps, base steps`);
        if (fixture.row === 6) {
            const [version, count, rate, endTick, reason] = result;
            const ticks = new Float32Array(result.buffer, 8 * Float64Array.BYTES_PER_ELEMENT);
            readTrajectory({ header: { version, count, rate, endTick, endReason: END_REASONS[reason], constants }, ticks });
        }
    }, 30_000);
}
