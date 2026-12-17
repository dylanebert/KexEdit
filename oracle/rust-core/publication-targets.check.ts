import { test } from "bun:test";
import assert from "node:assert/strict";
import { END_REASONS, LANE_WIDTHS, TICK_BYTES, TICK_FLOATS, TICK_LANES, type Lane } from "../../src/trajectory/trajectory";
import { compareRows, word } from "./packed-cases";
import { publicationCases } from "./publication-cases";
import { loadPublication, targets } from "./policy-targets";

type Reference = { id: string } & ({ header: string[]; rows: number[]; refusal?: unknown } |
    { kind: string; error: string });
const reference = (await Bun.file(`${import.meta.dir}/publication-targets-reference.jsonl`).text()).trim().split("\n")
    .map((line): Reference => JSON.parse(line));
assert.deepEqual(reference.map(r => r.id), publicationCases.map(c => c.id));
const lanes = Object.keys(TICK_LANES) as Lane[];
const bytes = Float32Array.BYTES_PER_ELEMENT;
const schemaLayout = lanes.flatMap(lane => [TICK_LANES[lane] * bytes, LANE_WIDTHS[lane] * bytes]);
const errorKinds = [undefined, "empty-intents", "evaluation", "publication"];

function verifyAnalytic(id: string, fixture: string, words: Uint32Array) {
    if (fixture !== "straight" && fixture !== "quarter-roll") return;
    const rows = new Float32Array(words.buffer, words.byteOffset, words.length);
    const lane = (tick: number, name: Lane) => {
        const offset = tick * TICK_FLOATS + TICK_LANES[name];
        return Array.from(rows.subarray(offset, offset + LANE_WIDTHS[name]));
    };
    const straight = fixture === "straight";
    // dt = 1/2: integrate each constant acceleration interval exactly.
    // v = v0 + a*t; s = v0*t + a*t²/2, with a = 2, 1, then 0.
    const speeds = straight ? [1, 2, 2.5, 2.5] : [1, 1];
    const distances = straight ? [0, 0.75, 1.875, 3.125] : [0, 1];
    const accelerations = straight ? [2, 2, 1, 0] : [0, 0];
    for (let tick = 0; tick < speeds.length; tick++) {
        const label = `${id} analytic tick ${tick}`;
        const s = distances[tick];
        for (const [name, expected] of Object.entries({ position: [0, 0, s === 0 ? 0 : -s], w: [0],
            speed: [speeds[tick]], distance: [s], a: [accelerations[tick]], reserved: [0, 0],
            omega: [0, 0, straight ? 0 : Math.fround(Math.PI / 2)] })) {
            assert.deepEqual(lane(tick, name as Lane), expected, `${label} lane ${name}`);
        }
        const q = lane(tick, "rotation");
        if (straight || tick === 0) assert.deepEqual(q, [0, 0, 0, 1], `${label} lane rotation`);
        else {
            // Positive authored roll turns around local -Z. Use the inventory's
            // raw packed endpoint bound, before any normalization.
            const expected = [0, 0, -Math.SQRT1_2, Math.SQRT1_2];
            const error = Math.min(...[-1, 1].map(sign => Math.hypot(...q.map((x, i) => sign * x - expected[i]))));
            assert(error <= 2 ** -22, `${label} lane rotation: error ${error} exceeds 2^-22`);
        }
    }
}

for (const target of targets) {
    let producer: ReturnType<typeof loadPublication> | undefined;
    for (const [i, fixture] of publicationCases.entries()) test(`${target} publication ${fixture.id}`, async () => {
        const mutant = process.env.KEXEDIT_PUBLICATION_MUTANT;
        const run = await (producer ??= loadPublication(target, mutant, mutant && `${mutant}/target-${target}`));
        const id = `${target} ${fixture.id}`;
        const ref = reference[i];
        const { metadata, rows, diagnostic } = run(id, fixture.initial, fixture.intents, fixture.rate, fixture.constants);
        const [status, version, count, rate, reason, endTick, g, com, hasRail, rail, friction, drag, mass,
            refusalTag, tick, need, have, stride, ...layout] = metadata;
        if ("error" in ref) {
            assert.equal(errorKinds[status], ref.kind, `${id}: error kind`);
            assert.equal(diagnostic, ref.error, `${id}: diagnostic`);
            assert(metadata.subarray(1).every(x => x === 0) && rows.every(x => x === 0xffffffff), `${id}: error exposed output`);
            return;
        }
        assert.equal(status, 0, `${id}: expected publication, got ${diagnostic}`);
        assert.equal(diagnostic, undefined, `${id}: unexpected diagnostic`);
        assert(hasRail === 0 || hasRail === 1, `${id}: invalid rail presence ${hasRail}`);
        assert.deepEqual([version, count, rate, END_REASONS[reason] ?? "invalid", endTick, g, com,
            hasRail ? rail : "absent", friction, drag, mass].map(word), ref.header, `${id}: header`);
        assert.equal(stride, TICK_BYTES, `${id}: row stride`);
        assert.deepEqual(layout, schemaLayout, `${id}: row offsets and widths (${lanes.join(", ")})`);
        const payload = { tick, need: word(need), have: word(have) };
        const quantity = ["speed magnitude", "normal discriminant", "lateral denominator × speed"][refusalTag - 2];
        assert.deepEqual(refusalTag === 0 ? undefined : refusalTag === 1
            ? { reason: "stalled", lane: "energy", ...payload }
            : { reason: "unsatisfiable", lane: "forces", quantity, ...payload }, ref.refusal, `${id}: refusal`);
        const prefix = rows.subarray(0, count * TICK_FLOATS);
        assert(rows.subarray(prefix.length).every(x => x === 0xffffffff), `${id}: wrote beyond the emitted prefix`);
        if (fixture.id === "changing") {
            assert.deepEqual(Array.from(prefix.subarray(-TICK_FLOATS)), ref.rows.slice(-TICK_FLOATS), `${id}: endpoint`);
        }
        compareRows(id, Array.from(prefix), ref.rows);
        verifyAnalytic(id, fixture.id, prefix);
    }, 30_000);
}
