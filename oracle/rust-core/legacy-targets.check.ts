import { beforeAll, expect, test } from "bun:test";
import { check, compare } from "./compare";
import { loadTransfers, runFields, targets, type PolicyTrace } from "./policy-targets";

const file = (name: string) => Bun.file(new URL(name, import.meta.url)).text();
type Fixture = { fields: string; length: number; speed: number; rows: string[] };
const cases = new Map<string, Fixture>();
for (const group of ["region", "span"]) {
    const fixtures = (await file(`legacy-${group}-cases.tsv`)).trimEnd().split("\ncase\t").slice(1);
    const pinned = (await file(`legacy-${group}-reference.tsv`)).trimEnd().split("\n");
    let offset = 0;
    for (const fixture of fixtures) {
        const [head, ...rows] = fixture.split("\n");
        const [name, version, speed, ...energy] = head.split("\t");
        const length = Number(rows.filter(row => !/^[TR]\t/.test(row)).at(-1)!.split("\t")[2]);
        check(name, "pin case header", pinned[offset++], group === "region" ? name : `${name}\t${length}`);
        const end = pinned.findIndex((row, i) => i >= offset && /^v[1-4]-/.test(row));
        cases.set(name, { fields: [[version, ...energy].join("\t"), ...rows].join("\n"), length,
            speed: speed === undefined ? 12 : Number(speed), rows: pinned.slice(offset, end < 0 ? undefined : end) });
        offset = end < 0 ? pinned.length : end;
    }
    check(group, "all pin rows assigned", offset, pinned.length);
}
const suffix = "v2-after-refusal";
cases.set(suffix, { ...cases.get("v2-seams")!, speed: -5 });
const outcomes = new Map<string, PolicyTrace>();
for (const row of (await file("legacy-motion-reference.jsonl")).trimEnd().split("\n")) {
    const { name, ...trace } = JSON.parse(row);
    outcomes.set(name, trace);
}
check("legacy motion pin", "cases", [...outcomes.keys()].sort(), [...cases.keys()].filter(name =>
    !cases.get(name)!.rows[0].startsWith("error ")).sort());

function compareRows(id: string, actual: string[], expected: string[]) {
    check(id, "region/intent row count", actual.length, expected.length);
    for (const [i, row] of expected.entries()) {
        if (row.startsWith("error ")) { check(id, "sampling diagnostic", actual[i], row); continue; }
        const [lane, quantity, start, end, ...fields] = row.split("\t");
        const found = actual[i].split("\t");
        if (lane === "intent") {
            const [_, tick, ...intent] = row.split("\t");
            check(id, `intent tick ${tick} row`, found.slice(0, 2), ["intent", tick]);
            check(id, `intent tick ${tick} field count`, found.length, intent.length + 2);
            const labels = intent.length === 5 ? ["pitch", "yaw", "roll", "speed target", "speed limit"]
                : ["shape", "pitch", "yaw", "roll", "energy", "speed target", "speed limit"];
            intent.forEach((value, j) => {
                const numeric = !Number.isNaN(Number(value));
                check(id, `${labels[j]} tick ${tick} intent`, numeric ? Number(found[j + 2]) : found[j + 2], numeric ? Number(value) : value);
            });
            continue;
        }
        const loc = `${lane} tick ${start}`;
        check(id, `${loc} region`, found.slice(0, 4), [lane, quantity, start, end]);
        check(id, `${loc} region field count`, found.length, fields.length + 4);
        for (const [j, field] of fields.entries()) {
            const value = found[j + 4];
            const label = j === 1 ? "limit" : "sample";
            check(id, `${loc} ${label} storage`, value.startsWith("["), field.startsWith("["));
            if (!field.startsWith("[")) { check(id, `${loc} ${label}`, Number(value), Number(field)); continue; }
            // JSON parses -0 without losing its sign.
            const a: number[] = JSON.parse(value), e: number[] = JSON.parse(field);
            check(id, `${loc} ${label} count`, a.length, e.length);
            e.forEach((n, k) => check(id, `${lane} tick ${Number(start) + k} ${label}`, a[k], n));
        }
    }
}

// Fixed absolute parity budgets: the cases cover at most 26 steps, speeds up to
// 16 m/s, and no ill-conditioned lateral or discriminant branch in the prefix.
// Allow accumulated binary64 rounding and different implementations of trig.
// The initial state and structured verdict/diagnostics do not use these bounds.
function compareMotion(id: string, actual: PolicyTrace, pin: PolicyTrace) {
    const bounded = (field: string, a: number, value: number) =>
        compare(id, field, a, { kind: "scalar", value, bound: 2 ** -36 });
    check(id, "verdict", actual.verdict, pin.verdict);
    check(id, "diagnostic", actual.diagnostic, pin.diagnostic);
    check(id, "refusal", actual.refusal, pin.refusal);
    check(id, "accepted count", actual.inputs.length, pin.inputs.length);
    check(id, "state count", actual.states.length, pin.states.length);
    check(id, "initial state", actual.states[0], pin.states[0]);
    for (const [tick, input] of pin.inputs.entries()) {
        const found = actual.inputs[tick];
        for (const [axis, i] of ["pitch", "yaw", "roll"].map((axis, i) => [axis, i] as const)) {
            bounded(`${axis} tick ${tick} accepted rate`, found.omega[i], input.omega[i]);
        }
        bounded(`speed tick ${tick} accepted acceleration`, found.a, input.a);
        const [a, e] = [actual.states[tick + 1], pin.states[tick + 1]];
        for (let j = 0; j < 3; j++) bounded(`tick ${tick + 1} position[${j}]`, a.position[j], e.position[j]);
        compare(id, `tick ${tick + 1} frame`, a.rotation, { kind: "quaternion", value: e.rotation, bound: 2 ** -40, normalize: false });
        bounded(`tick ${tick + 1} speed`, a.speed, e.speed);
        bounded(`tick ${tick + 1} distance`, a.distance, e.distance);
    }
}

for (const target of targets) {
    let call: Awaited<ReturnType<typeof loadTransfers<"legacyTrace">>>["legacyTrace"];
    beforeAll(async () => {
        ({ legacyTrace: call } = await loadTransfers(target, `${import.meta.dir}/legacy-target`, "kexedit_legacy_oracle", ["legacyTrace"]));
    }, 30_000);
    const run = (id: string, fixture: Fixture) => {
        const { text, trace } = runFields(call, id, fixture.fields, { length: fixture.length,
            initial: { position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: fixture.speed },
            constants: { g: 9.81, mass: 1, heartToCom: 0, friction: 0, drag: 0 } });
        return { rows: text.trimEnd().split("\n"), trace };
    };

    test(`${target}: interior perturbation after refusal`, () => {
        const id = `${target} ${suffix}`;
        const fixture = cases.get(suffix)!;
        const base = run(id, fixture);
        compareRows(id, base.rows, fixture.rows);
        check(id, "baseline refusal tick", base.trace?.refusal?.tick, 1);
        const fields = fixture.fields.replace("R\t2\t6\t2\tcubic", "R\t2\t6\t4\tcubic");
        const changed = run(id, { ...fixture, fields });
        check(id, "unchanged trace", changed.trace, base.trace);
        expect(() => compareRows(id, changed.rows, fixture.rows)).toThrow(`${id} roll tick 3 sample: expected 0.3125, got 0.625`);
        const intents = (rows: string[]) => rows.filter(row => row.startsWith("intent\t"));
        expect(() => compareRows(id, intents(changed.rows), intents(fixture.rows)))
            .toThrow(`${id} roll tick 3 intent: expected 0.3125, got 0.625`);
    });

    for (const [name, fixture] of cases) test(`${target}: ${name}`, () => {
        const id = `${target} ${name}`;
        const { rows, trace } = run(id, fixture);
        compareRows(id, rows, fixture.rows);
        const pin = outcomes.get(name);
        if (!pin) { check(id, "trace after sampling error", trace, undefined); return; }
        if (!trace) throw new Error(`${id}: missing policy trace`);
        compareMotion(id, trace, pin);
        if (name === "v3-rates") {
            // Body rates are copied, not multiplied by the cruise speed of 8 m/s.
            for (const [tick, input] of trace.inputs.entries()) {
                check(id, `tick ${tick} body-rate input`, input, { omega: [0.125, -0.25, -0], a: 0 });
            }
        }
        if (name === "v4-both-seams") {
            // Dyadic curvature times 16 m/s gives exact rates throughout the middle span.
            for (let tick = 2; tick < 5; tick++) {
                check(id, `tick ${tick} geometric input`, trace.inputs[tick], { omega: [2, -1, 4], a: 0 });
            }
        }
        if (name === suffix) {
            // Reverse motion accelerates toward +8 at 1 m/s² for one tick.
            // Its speed magnitude falls below 5 at tick 1, but all 26 intents must resolve.
            check(id, "accepted prefix", trace.inputs.map(input => input.a), [1]);
            check(id, "accepted speed", trace.states[1].speed, -4.99);
            compare(id, "accepted signed distance", trace.states[1].distance,
                { kind: "scalar", value: (-5 - 4.99) / 200, bound: 2 ** -53 });
        }
    });
}
