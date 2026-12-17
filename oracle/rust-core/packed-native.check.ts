import { afterAll, beforeAll, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { LANE_WIDTHS, TICK_BYTES, TICK_LANES, type Lane } from "../../src/trajectory/trajectory";
import { cases, compareRows, word } from "./packed-cases";

let binary: string;
let target: string | undefined;
let refs: Map<string, { header: string[]; rows: number[] } | { error: string }>;

beforeAll(async () => {
    const reference = await Bun.file(`${import.meta.dir}/packed-reference.jsonl`).text();
    refs = new Map(reference.trim().split("\n").map(line => {
        const record = JSON.parse(line);
        return [record.id, record];
    }));
    const override = process.env.KEXEDIT_PACKED_NATIVE_BINARY;
    if (override) {
        binary = resolve(override);
        return;
    }
    target = mkdtempSync(join(tmpdir(), "kexedit-packed-native-"));
    const kernel = resolve(import.meta.dir, "../../src/trajectory/kernel");
    const build = Bun.spawnSync(["cargo", "build", "--quiet", "--locked", "--release", "--features", "policy-test",
        "--example", "packed_prefix", "--target-dir", target], { cwd: kernel, stderr: "inherit", stdout: "inherit" });
    assert.equal(build.exitCode, 0, "native packed prefix release build");
    binary = join(target, "release", "examples", process.platform === "win32" ? "packed_prefix.exe" : "packed_prefix");
}, 20_000);

afterAll(() => {
    if (target) rmSync(target, { recursive: true, force: true });
});

const bytes = Float32Array.BYTES_PER_ELEMENT;
const schemaLayout = Object.entries(TICK_LANES).map(([name, offset]) =>
    `${name}:${offset * bytes}:${LANE_WIDTHS[name as Lane] * bytes}`).sort();

for (const { id, initial: s, constants: c, rate, intents } of cases) {
    test(`native packed ${id}`, () => {
        const ref = refs.get(id);
        assert(ref, `${id}: missing pinned record`);
        const source = [id, rate, c.g, c.heartToCom, c.heartToRail ?? "absent", c.friction, c.drag, c.mass,
            ...s.position, ...s.rotation, s.speed, s.distance,
            ...intents.flatMap(({ shape, energy }) => {
                assert(shape.kind !== "geometry");
                return [shape.kind, ...(shape.kind === "rates" ? shape.omega : [shape.normal, shape.lateral, shape.roll]),
                    energy.kind, ...(energy.kind === "free" ? [] : [energy.target, energy.accel])];
            }),
        ].map(word).join(" ");
        const result = Bun.spawnSync([binary], { stdin: Buffer.from(source), stderr: "inherit" });
        assert.equal(result.exitCode, 0, `native ${id}: producer exit code`);
        const output = result.stdout.toString().trimEnd().split("\n");
        if ("error" in ref) {
            assert.deepEqual(output, [`${id} error ${ref.error}`], `native ${id}: entry diagnostic`);
            return;
        }
        assert.equal(output.length, 3, `native ${id}: unexpected output: ${output.join("\n")}`);
        const [actualId, ...header] = output[0].split(" ");
        assert.equal(actualId, id);
        assert.deepEqual(header, ref.header, `native ${id}: header`);
        const [stride, ...layout] = output[1].split(" ");
        assert.equal(Number(stride), TICK_BYTES, `native ${id}: row stride`);
        assert.deepEqual(layout.sort(), schemaLayout, `native ${id}: row field layout`);
        compareRows(`native ${id}`, output[2].trim().split(" ").map(Number), ref.rows);
    });
}
