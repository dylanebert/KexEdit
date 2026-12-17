import { test } from "bun:test";
import { join } from "node:path";
import type { LaneDocument } from "../../src/authoring/document";
import { decimal, shapedCases } from "./shaped-region-cases";

const kernel = join(import.meta.dir, "../../src/trajectory/kernel");
const build = Bun.spawnSync(["cargo", "build", "--locked", "--features", "policy-test", "--example", "sample_shaped_regions"],
    { cwd: kernel, env: { ...process.env, CARGO_TARGET_DIR: join(kernel, "target") }, stderr: "inherit" });
if (build.exitCode !== 0) throw new Error(`native shaped region driver build failed (${build.exitCode})`);

function native(doc: LaneDocument): string[] {
    const { length, initialLanes, transitions, energy } = doc;
    const fields = [length, ...(["pitch", "yaw", "roll", "speed"] as const).flatMap(lane => {
        const seed = initialLanes[lane];
        return seed ? [seed.quantity, decimal(seed.value)] : ["none"];
    }), energy.kind, ...(energy.kind === "driven" ? [decimal(energy.target), decimal(energy.accel)] : []),
    transitions.length, ...transitions.flatMap(({ lane, start, end, to, shape: { id, params } }) => {
        const head = [lane, start, end, decimal(to), id];
        if (params === null) return [...head, "null"];
        if (Array.isArray(params) && params.length === 2 && typeof params[0] === "number" && typeof params[1] === "number") {
            return [...head, "pair", decimal(params[0]), decimal(params[1])];
        }
        throw new Error(`unexpected fixture parameters for ${id}`);
    })];
    const child = Bun.spawnSync([join(kernel, "target/debug/examples/sample_shaped_regions")],
        { stdin: Buffer.from(fields.join(" ")), stderr: "inherit" });
    if (child.exitCode !== 0) throw new Error(`native shaped region driver failed (${child.exitCode})`);
    // Rust and JS may spell the same binary64 differently, especially -0.
    return child.stdout.toString().trimEnd().split("\n").map(row => row.startsWith("error ") ? row
        : row.split(" ").map(token => Number.isFinite(Number(token)) ? decimal(Number(token)) : token).join(" "));
}

const text = await Bun.file(join(import.meta.dir, "shaped-region-reference.txt")).text();
const expected = new Map(text.trimEnd().split(/^case /m).slice(1).map(block => {
    const [id, ...rows] = block.trimEnd().split("\n");
    return [id, rows] as const;
}));
if (expected.size !== Object.keys(shapedCases).length) throw new Error("shaped reference case count mismatch");

for (const [id, doc] of Object.entries(shapedCases)) {
    test(id, () => {
        const rows = expected.get(id);
        if (!rows) throw new Error(`missing reference case ${id}`);
        const actual = native(doc);
        for (let i = 0; i < Math.max(rows.length, actual.length); i++) {
            if (actual[i] !== rows[i]) throw new Error(`native ${id}, row ${i + 1}: expected ${rows[i]}, got ${actual[i]}`);
        }
    });
}
