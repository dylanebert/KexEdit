import { beforeAll, expect, test } from "bun:test";
import { load, rows, targets, utf8, type Run } from "./authoring-target";
import { check } from "./compare";

const bytes = new TextEncoder();
type Fields = { initial: { position: string[] }; constants: unknown };
type Header = ["ok", Fields, number, number] | ["error", number[]];
type Save = [name: string, source: string, kex: string, ride: string, fields: Fields];

function unpack(id: string, response: Uint8Array) {
    const end = response.indexOf(10);
    if (end === -1) throw new Error(`${id}: missing reply header`);
    let header: Header;
    try {
        header = JSON.parse(utf8.decode(response.subarray(0, end)));
    } catch (cause) {
        throw new Error(`${id}: invalid reply header`, { cause });
    }
    const payload = response.subarray(end + 1);
    const [verdict] = header;
    if (verdict === "error") {
        check(id, "error payload length", payload.length, 0);
        return { verdict, diagnostic: header[1] };
    }
    const [, fields, kexLength, rideLength] = header;
    if (![kexLength, rideLength].every(n => Number.isSafeInteger(n) && n > 0)) {
        throw new Error(`${id}: invalid canonical output lengths`);
    }
    check(id, "canonical payload length", payload.length, kexLength + rideLength);
    return { verdict, fields, kex: payload.subarray(0, kexLength), ride: payload.subarray(kexLength) };
}

function checkBytes(id: string, format: string, actual: Uint8Array, expected: Uint8Array) {
    for (let i = 0; i < Math.max(actual.length, expected.length); i++) {
        if (actual[i] !== expected[i]) check(id, `${format} byte offset ${i}`, actual[i], expected[i]);
    }
}

function compareSave(id: string, reply: ReturnType<typeof unpack>, [, , kex, ride, fields]: Save) {
    check(id, "verdict", reply.verdict, "ok");
    if (reply.verdict !== "ok") return;
    check(id, "fields", reply.fields, fields);
    checkBytes(id, ".kex", reply.kex, bytes.encode(kex));
    checkBytes(id, ".ride.json", reply.ride, bytes.encode(ride));
}

const saves = await rows<Save>("v5-save-reference.jsonl");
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
        const reply = unpack(id, run(id, bytes.encode(pin[1])));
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
        const [name, source] = pin;
        const id = `${target} ${name}`;
        const reply = unpack(id, run(id, bytes.encode(source)));
        compareSave(id, reply, pin);
        if (reply.verdict !== "ok") return;
        for (const [format, output] of [[".kex", reply.kex], [".ride.json", reply.ride]] as const) {
            const reopened = `${id} reopened ${format}`;
            compareSave(reopened, unpack(reopened, run(reopened, output)), pin);
        }
    });

    for (const [name, source, diagnostic] of errors) test(`${target}: v5 ${name}`, () => {
        const id = `${target} ${name}`;
        const reply = unpack(id, run(id, bytes.encode(source)));
        check(id, "verdict", reply.verdict, "error");
        if (reply.verdict === "error") {
            check(id, "diagnostic", String.fromCharCode(...reply.diagnostic), String.fromCharCode(...diagnostic));
            check(id, "diagnostic UTF-16 units", reply.diagnostic, diagnostic);
        }
    });
}
