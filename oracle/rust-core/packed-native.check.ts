import assert from "node:assert/strict";
import { LANE_WIDTHS, TICK_BYTES, TICK_LANES, type Lane } from "../../src/trajectory/trajectory";
import { cases, compareRows, word } from "./packed-cases";

const [binary, only] = process.argv.slice(2);
assert(binary, "usage: bun packed-native.check.ts NATIVE_BINARY [CASE]");
const selected = cases.filter(c => !only || c.id === only);
assert(selected.length, `unknown packed case ${only}`);
const source = selected.map(({ id, initial: s, constants: c, rate, intents }) => [
    id, rate, c.g, c.heartToCom, c.heartToRail ?? "absent", c.friction, c.drag, c.mass,
    ...s.position, ...s.rotation, s.speed, s.distance,
    ...intents.flatMap(({ shape, energy }) => {
        assert(shape.kind !== "geometry");
        return [shape.kind, ...(shape.kind === "rates" ? shape.omega : [shape.normal, shape.lateral, shape.roll]),
            energy.kind, ...(energy.kind === "free" ? [] : [energy.target, energy.accel])];
    }),
].map(word).join(" ")).join("\n");
const result = Bun.spawnSync([binary], { stdin: Buffer.from(source), stderr: "inherit" });
assert.equal(result.exitCode, 0, "native packed prefix process");
const output = result.stdout.toString().trimEnd().split("\n");
assert.equal(output.length, selected.length * 3, "native packed prefix record count");
const refs = (await Bun.file(`${import.meta.dir}/packed-reference.jsonl`).text()).trim().split("\n")
    .map(line => JSON.parse(line) as { id: string; header: string[]; rows: number[] });
const bytes = Float32Array.BYTES_PER_ELEMENT;
const schemaLayout = Object.entries(TICK_LANES).map(([name, offset]) =>
    `${name}:${offset * bytes}:${LANE_WIDTHS[name as Lane] * bytes}`).sort();
for (const [i, c] of selected.entries()) {
    const ref = refs.find(r => r.id === c.id);
    assert(ref, `${c.id}: missing pinned record`);
    const [id, ...header] = output[i * 3].split(" ");
    assert.equal(id, c.id);
    assert.deepEqual(header, ref.header, `native ${id}: header`);
    const [stride, ...layout] = output[i * 3 + 1].split(" ");
    assert.equal(Number(stride), TICK_BYTES, `native ${id}: row stride`);
    assert.deepEqual(layout.sort(), schemaLayout, `native ${id}: row field layout`);
    compareRows(`native ${id}`, output[i * 3 + 2].trim().split(" ").map(Number), ref.rows);
}
console.log(`native packed prefixes: ${selected.length} matched`);
