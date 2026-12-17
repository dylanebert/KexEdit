import { beforeAll, expect, test } from "bun:test";
import { load, rows, targets, type Run } from "./authoring-target";
import { check } from "./compare";
import { bytes, checkRejection, checkRoundtrip, compareSave, unpack, type Save } from "./save-target";

type Fields = { lanes: { speed: { accelerationLimit?: string | string[] }[] } };
type Result = ["ok", Fields] | ["error", number[]];
const cases = await rows<[string, string]>("sampled-document-cases.jsonl");
const reference = await rows<[string, Result]>("sampled-document-reference.jsonl");
const outputs = await rows<[string, string, string]>("sampled-save-reference.jsonl");
check("v6 document pins", "case names", cases.map(([name]) => name), reference.map(([name]) => name));
check("v6 save pins", "case names", outputs.map(([name]) => name),
    reference.filter(([, result]) => result[0] === "ok").map(([name]) => name));
const byName = new Map(outputs.map(([name, kex, ride]) => [name, { kex, ride }]));

const saves: Save<Fields>[] = [];
const errors: [string, string, number[]][] = [];
for (const [i, [name, source]] of cases.entries()) {
    const [, result] = reference[i];
    if (result[0] === "error") {
        errors.push([name, source, result[1]]);
    } else {
        const { kex, ride } = byName.get(name)!;
        saves.push([name, source, kex, ride, result[1]]);
    }
}

for (const target of targets) {
    let run: Run;
    beforeAll(async () => { run = await load(target, "roundtrip_v6"); }, 60_000);

    test(`${target}: v6 reply perturbation`, () => {
        const pin = saves.find(([name]) => name === "stamped-geometric-and-equal-vector")!;
        const id = `${target} ${pin[0]}`;
        const reply = unpack<Fields>(id, run(id, bytes.encode(pin[1])));
        compareSave(id, reply, pin);
        if (reply.verdict !== "ok") throw new Error(`${id}: no accepted reply to perturb`);
        const speed = reply.fields.lanes.speed[0];
        const limits = speed.accelerationLimit;
        speed.accelerationLimit = "8000000000000000";
        expect(() => compareSave(id, reply, pin)).toThrow(`${id} fields.lanes.speed.0.accelerationLimit:`);
        speed.accelerationLimit = limits;
        const offset = 1332; // '[' of the first accelerationLimit in the stamped pin
        check(id, "vector opening byte", reply.kex[offset], 91);
        reply.kex[offset] = 45;
        expect(() => compareSave(id, reply, pin)).toThrow(`${id} .kex byte offset ${offset}: expected 91, got 45`);
    });

    for (const pin of saves) test(`${target}: v6 ${pin[0]}`, () => {
        checkRoundtrip(run, `${target} ${pin[0]}`, pin);
    });

    for (const [name, source, diagnostic] of errors) test(`${target}: v6 ${name}`, () => {
        const id = `${target} ${name}`;
        checkRejection(id, unpack(id, run(id, bytes.encode(source))), diagnostic);
    });
}
