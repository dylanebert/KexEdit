import { test } from "bun:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { constants } from "../../src/trajectory/fixtures.fixture";
import { END_REASONS, readTrajectory, TICK_BYTES } from "../../src/trajectory/trajectory";
import { loadTransfers, targets } from "./policy-targets";

const kernel = resolve(import.meta.dir, "../../src/trajectory/kernel");
const source = process.env.KEXEDIT_EXECUTION_MUTANT ?? kernel;
const build = process.env.KEXEDIT_EXECUTION_MUTANT ? `${source}/target` : `${kernel}/target/execution-oracle`;
const fixtures = [
    { name: "boundary", row: 2047, header: [1, 5001, 100, 5000, 0], work: [1, 3976, 5000] },
    { name: "late", row: 3500, header: [1, 5001, 100, 5000, 0], work: [3, 1928, 5000] },
    { name: "exact-fit append", row: 6, header: [1, 8, 100, 7, 1], work: [0, 7, 6] },
];

for (const target of targets) {
    let producer: ReturnType<typeof loadTransfers<"executionRestart">> | undefined;
    for (const fixture of fixtures) test(`${target} execution ${fixture.name}`, async () => {
        const { executionRestart } = await (producer ??= loadTransfers(target, source, "kexedit_trajectory_kernel",
            ["executionRestart"], ["--offline", "--features", "policy-test"], build));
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
