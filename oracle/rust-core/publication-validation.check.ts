import { afterAll, beforeAll, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { TICK_BYTES } from "../../src/trajectory/trajectory";

interface Case { id: string; input: string; diagnostic: string }
const cases: Case[] = (await Bun.file(`${import.meta.dir}/publication-validation-reference.jsonl`).text())
    .trim().split("\n").map(line => JSON.parse(line));
let binary: string;
let target: string | undefined;

beforeAll(() => {
    target = mkdtempSync(join(tmpdir(), "kexedit-validation-native-"));
    const kernel = resolve(import.meta.dir, "../../src/trajectory/kernel");
    const build = Bun.spawnSync(["cargo", "build", "--quiet", "--locked", "--release", "--features", "policy-test",
        "--example", "validate_prefix", "--target-dir", target], { cwd: kernel, stderr: "inherit", stdout: "inherit" });
    assert.equal(build.exitCode, 0, "native validation release build");
    binary = join(target, "release", "examples", process.platform === "win32" ? "validate_prefix.exe" : "validate_prefix");
}, 20_000);

afterAll(() => {
    if (target) rmSync(target, { recursive: true, force: true });
});

function validate(input: string) {
    const result = Bun.spawnSync([binary], { stdin: Buffer.from(input), stderr: "inherit" });
    assert.equal(result.exitCode, 0, "native validation producer exit code");
    return result.stdout.toString().trimEnd();
}

for (const { id, input, diagnostic } of cases) {
    test(`native validation ${id}`, () => assert.equal(validate(input), diagnostic, id));
}

// Rust storage bounds, not JS reader expectations. Exercise the real release
// validator without allocating a buffer anywhere near these sizes.
const pointerBits = ["ia32", "arm"].includes(process.arch) ? 32n : 64n;
const maxSlice = ((1n << (pointerBits - 1n)) - 1n) / BigInt(TICK_BYTES);
const maxProduct = ((1n << pointerBits) - 1n) / BigInt(TICK_BYTES);
for (const [id, count, diagnostic] of [
    ["byte range exact fit", maxSlice,
        `trajectory ticks: expected ${maxSlice * BigInt(TICK_BYTES / 4)} floats for count ${maxSlice}, got 0`],
    ["byte range one over", maxSlice + 1n, `trajectory ticks: count ${maxSlice + 1n} exceeds addressable storage`],
    ["byte multiplication overflow", maxProduct + 1n, `trajectory ticks: count ${maxProduct + 1n} exceeds addressable storage`],
] as const) {
    test(`native validation ${id}`, () => assert.equal(validate(`1 ${count} 100 ${count - 1n} 10 -1 500 absent 0 0`), diagnostic));
}
