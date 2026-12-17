import { beforeAll, expect, test } from "bun:test";
import { load, rows, targets, type Run } from "./authoring-target";
import { check } from "./compare";
import { bytes, checkRejection, checkRoundtrip, compareSave, unpack, type Save } from "./save-target";

type Result = ["ok", unknown] | ["error", number[]];
const outputs = await rows<[string, string, string]>("legacy-save-reference.jsonl");
const byName = new Map(outputs.map(([name, kex, ride]) => [name, { kex, ride }]));
const saves: Save[] = [];
const errors: [string, string, number[]][] = [];
for (const group of ["v1", "v2", "v3-v4"]) {
    const cases = await rows<[string, string]>(`legacy-${group}-cases.jsonl`);
    const reference = await rows<[string, Result]>(`legacy-${group}-reference.jsonl`);
    check(`legacy ${group} document pins`, "case names", cases.map(([name]) => name), reference.map(([name]) => name));
    for (const [i, [name, source]] of cases.entries()) {
        const id = `${group}/${name}`;
        const [, result] = reference[i];
        if (result[0] === "error") {
            errors.push([id, source, result[1]]);
        } else {
            const output = byName.get(id);
            if (!output) throw new Error(`${id}: missing pinned save outputs`);
            saves.push([id, source, output.kex, output.ride, result[1]]);
        }
    }
}
check("legacy save pins", "case names", outputs.map(([name]) => name), saves.map(([name]) => name));

for (const target of targets) {
    let run: Run;
    beforeAll(async () => { run = await load(target, "roundtrip_legacy"); }, 60_000);

    test(`${target}: legacy reply perturbation`, () => {
        const pin = saves.find(([name]) => name === "v1/legal-end-key")!;
        const id = `${target} ${pin[0]}`;
        const reply = unpack<{ spans: { normal: { value: string }[] }[] }>(id, run(id, bytes.encode(pin[1])));
        compareSave(id, reply, pin);
        if (reply.verdict !== "ok") throw new Error(`${id}: no accepted reply to perturb`);
        const key = reply.fields.spans[0].normal[1];
        key.value = "0000000000000000";
        expect(() => compareSave(id, reply, pin)).toThrow(`${id} fields.spans.0.normal.1.value:`);
        key.value = "8000000000000000";
        for (const [format, offset, output] of [[".kex", 497, reply.kex], [".ride.json", 485, reply.ride]] as const) {
            check(id, `${format} signed-zero opening byte`, output[offset], 45);
            output[offset] = 48;
            expect(() => compareSave(id, reply, pin)).toThrow(`${id} ${format} byte offset ${offset}: expected 45, got 48`);
            output[offset] = 45;
        }
    });

    for (const pin of saves) test(`${target}: legacy ${pin[0]}`, () => {
        checkRoundtrip(run, `${target} ${pin[0]}`, pin);
    });

    for (const [name, source, diagnostic] of errors) test(`${target}: legacy ${name}`, () => {
        const id = `${target} ${name}`;
        checkRejection(id, unpack(id, run(id, bytes.encode(source))), diagnostic);
    });
}
