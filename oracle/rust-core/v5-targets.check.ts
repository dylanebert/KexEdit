import { beforeAll, expect, test } from "bun:test";
import { load, rows, targets, type Run } from "./authoring-target";
import { check } from "./compare";
import { bytes, checkRejection, checkRoundtrip, compareSave, unpack, type Save } from "./save-target";

type Fields = { initial: { position: string[] }; constants: unknown };
const saves = await rows<Save<Fields>>("v5-save-reference.jsonl");
const byName = new Map(saves.map(row => [row[0], row]));
check("v5 save pins", "unique names", byName.size, saves.length);
const errors: [string, string, number[]][] = [];
for (const corpus of ["ride-state", "lane-document"] as const) {
    const cases = await rows<[string, string]>(`${corpus}-cases.jsonl`);
    const reference = await rows<[string, ["ok", unknown, unknown?] | ["error", number[]]]>(`${corpus}-reference.jsonl`);
    check(corpus, "pinned names", cases.map(([name]) => name), reference.map(([name]) => name));
    for (const [i, [name, source]] of cases.entries()) {
        const [, result] = reference[i];
        if (result[0] === "error") {
            errors.push([name, source, result[1]]);
        } else {
            const save = byName.get(name);
            if (!save) throw new Error(`${name}: missing canonical save pin`);
            check(name, "pinned source", save[1], source);
            if (corpus === "lane-document") check(name, "pinned fields", save[4], result[1]);
            else {
                check(name, "pinned initial", save[4].initial, result[1]);
                check(name, "pinned constants", save[4].constants, result[2]);
            }
        }
    }
}

for (const target of targets) {
    let run: Run;
    beforeAll(async () => { run = await load(target, "roundtrip_v5"); }, 60_000);

    test(`${target}: v5 reply perturbation`, () => {
        const pin = byName.get("empty-seeds-document-only")!;
        const id = `${target} ${pin[0]}`;
        const reply = unpack<Fields>(id, run(id, bytes.encode(pin[1])));
        compareSave(id, reply, pin);
        if (reply.verdict !== "ok") throw new Error(`${id}: no accepted reply to perturb`);
        const position = reply.fields.initial.position;
        position[0] = "0000000000000000";
        expect(() => compareSave(id, reply, pin)).toThrow(`${id} fields.initial.position.0:`);
        position[0] = "8000000000000000";
        const offset = reply.kex.indexOf(45); // minus sign on the first signed zero
        check(id, "signed-zero byte offset", offset, bytes.encode(pin[2]).indexOf(45));
        reply.kex[offset] = 32;
        expect(() => compareSave(id, reply, pin)).toThrow(`${id} .kex byte offset ${offset}: expected 45, got 32`);
    });

    for (const pin of saves) test(`${target}: v5 ${pin[0]}`, () => {
        checkRoundtrip(run, `${target} ${pin[0]}`, pin);
    });

    for (const [name, source, diagnostic] of errors) test(`${target}: v5 ${name}`, () => {
        const id = `${target} ${name}`;
        checkRejection(id, unpack(id, run(id, bytes.encode(source))), diagnostic);
    });
}
