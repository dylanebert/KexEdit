import { utf8, type Run } from "./authoring-target";
import { check } from "./compare";

export const bytes = new TextEncoder();
type Header<Fields> = ["ok", Fields, number, number] | ["error", number[]];
export type Save<Fields = unknown> = [name: string, source: string, kex: string, ride: string, fields: Fields];

export function unpack<Fields = unknown>(id: string, response: Uint8Array) {
    const end = response.indexOf(10);
    if (end === -1) throw new Error(`${id}: missing reply header`);
    let header: Header<Fields>;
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

export function compareSave(id: string, reply: ReturnType<typeof unpack>, [, , kex, ride, fields]: Save) {
    check(id, "verdict", reply.verdict, "ok");
    if (reply.verdict !== "ok") return;
    check(id, "fields", reply.fields, fields);
    checkBytes(id, ".kex", reply.kex, bytes.encode(kex));
    checkBytes(id, ".ride.json", reply.ride, bytes.encode(ride));
}

export function checkRoundtrip(run: Run, id: string, pin: Save) {
    const reply = unpack(id, run(id, bytes.encode(pin[1])));
    compareSave(id, reply, pin);
    if (reply.verdict !== "ok") return;
    for (const [format, output] of [[".kex", reply.kex], [".ride.json", reply.ride]] as const) {
        const reopened = `${id} reopened ${format}`;
        compareSave(reopened, unpack(reopened, run(reopened, output)), pin);
    }
}

export function checkRejection(id: string, reply: ReturnType<typeof unpack>, diagnostic: number[]) {
    check(id, "verdict", reply.verdict, "error");
    if (reply.verdict === "error") {
        check(id, "diagnostic", String.fromCharCode(...reply.diagnostic), String.fromCharCode(...diagnostic));
        check(id, "diagnostic UTF-16 units", reply.diagnostic, diagnostic);
    }
}
