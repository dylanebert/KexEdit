import { beforeAll, test } from "bun:test";
import assert from "node:assert/strict";
import { LANE_WIDTHS, TICK_BYTES, TICK_LANES, type Lane } from "../../src/trajectory/trajectory";
import { cases, compareRows, word } from "./packed-cases";

import { buildPublicationExample } from "./publication-native";

let binary: string;
let refs: Map<string, { header: string[]; rows: number[] } | { error: string }>;

beforeAll(async () => {
    const reference = await Bun.file(`${import.meta.dir}/packed-reference.jsonl`).text();
    refs = new Map(reference.trim().split("\n").map(line => {
        const record = JSON.parse(line);
        return [record.id, record];
    }));
    binary = buildPublicationExample("packed_prefix", process.env.KEXEDIT_PACKED_NATIVE_BINARY);
}, 20_000);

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
