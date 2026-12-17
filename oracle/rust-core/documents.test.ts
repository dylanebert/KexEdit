import { test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adapter } from "./adapter";
import { check, compare, diagnostic, hex } from "./compare";

const root = join(import.meta.dir, "../..");
const authoring = join(root, "src/authoring");
const legacy = (name: string) => join(authoring, `${name}.ride.json`);
const canonical = (name: string) => join(import.meta.dir, "canonical", `${name}.kex`);
const text = (file: string) => readFileSync(file, "utf8");
const { command: run, openSavedRide } = adapter;
const utf8 = (value: string) => new TextEncoder().encode(value);
function bytes(id: string, field: string, actual: string, expected: string) {
    compare(id, field, utf8(actual), { kind: "bytes", hex: hex(utf8(expected)) });
}
function temporary(block: (file: string) => void) {
    const dir = mkdtempSync(join(tmpdir(), "kex-oracle-"));
    try { block(join(dir, "ride.kex")); } finally { rmSync(dir, { recursive: true, force: true }); }
}

for (const name of ["straight", "retime", "body-rates", "geometric-handoff", "first-drop", "manual"]) {
    test(`canonical bytes: ${name} legacy and native reopen`, () => {
        const expected = text(canonical(name));
        for (const file of [legacy(name), canonical(name)]) {
            const { code, stderr, stdout } = run("get", file);
            check(name, "get.status", { code, stderr }, { code: 0, stderr: "" });
            bytes(name, "get.stdout", stdout, expected);
        }
    }, 2_000);
}

test("safe tick limit and malformed documents are distinguished from evaluation failure", () => {
    const base = text(canonical("first-drop"));
    const limit = 9007199254740991;
    const input = (length: number) => base.replace('"length": 650', `"length": ${length}`);
    const result = openSavedRide(input(limit));
    check("safe-tick", "length", result.version === 5 && result.length, limit);
    for (const [id, raw, expected] of [
        ["unsafe-tick", input(limit + 1), "ride document length: expected a nonnegative safe integer tick"],
        ["duplicate-member", base.replace('"kex": 1', '"kex": 1, "k\\u0065x": 1'), "ride document root.kex: duplicate JSON member"],
        ["packed-initial", base.replace('"speed": 6.7', '"speed": 1e40'), "ride document initial.speed: expected a finite Float32 value"],
        ["overflow-number", base.replace('"speed": 6.7', '"speed": 1e999'), "ride document initial.speed: expected a finite number"],
    ]) check(id, "parse diagnostic", diagnostic(() => openSavedRide(raw)), expected);
});

test("atomic edit, signed-zero inverse and canonical undo", () => temporary(file => {
    const id = "atomic-edit";
    const base = text(canonical("first-drop"));
    writeFileSync(file, base);
    const speed = '{"p":["initial","speed"],"od":6.7,"oi":-0}';
    const stale = run("apply", file, `[${speed},{"p":["length"],"od":651,"oi":652}]`);
    check(id, "failed result", stale, { code: 1, stdout: "", stderr: 'op 1: stale old value at ["length"]\n' });
    bytes(id, "failed file", text(file), base);
    const edit = run("apply", file, `[${speed}]`);
    check(id, "apply status", [edit.code, edit.stderr], [0, ""]);
    // Compare the inverse as bytes, including the sign on the old value.
    bytes(id, "inverse", edit.stdout, '[{"p":["initial","speed"],"od":-0,"oi":6.7}]\n');
    bytes(id, "edited file", text(file), base.replace('"speed": 6.7', '"speed": -0'));
    const undone = run("undo", file, edit.stdout);
    check(id, "undo status", [undone.code, undone.stderr], [0, ""]);
    bytes(id, "undo.stdout", undone.stdout, base);
    bytes(id, "restored file", text(file), base);
}), 2_000);

const driven = (value: number, accelerationLimit: number) => ({ quantity: "speedMps", value, accelerationLimit });
const sample = (pitch: string, p: number, yaw: string, y: number, r: number, speed: object, roll = "rollRadPerSecond") => ({
    pitch: { quantity: pitch, value: p }, yaw: { quantity: yaw, value: y }, roll: { quantity: roll, value: r }, speed,
});
const legacyForce = (p: number, r: number, speed: object) => sample("normalG", p, "lateralG", 0, r, speed);

test("sample matrix probes before, at and after the seam and both out-of-range ends", () => temporary(file => {
    const v1 = JSON.parse(text(legacy("straight")));
    v1.spans[0].normal.push({ tick: 50, value: 1.5, ease: "hold" });
    const v5 = JSON.parse(text(canonical("first-drop")));
    v5.initialLanes.pitch.value = 1;
    v5.length = 4;
    v5.transitions = [[0, 2, 2], [2, 4, 4]].map(([start, end, to]) =>
        ({ lane: "pitch", quantity: "normalG", start, end, to, shape: { id: "linear", params: null } }));
    writeFileSync(file, JSON.stringify(v1));
    const manual = JSON.parse(text(legacy("manual")));
    const probe = (id: string, path: string, length: number, start: number, expected: object[]) => {
        for (const tick of [-1, length]) check(id, `sample.${tick}.error`, run("sample", path, String(tick)),
            { code: 1, stdout: "", stderr: `sample tick: expected an integer in [0, ${length})\n` });
        for (const [i, value] of expected.entries()) {
            const tick = start + i;
            const result = run("sample", path, String(tick));
            check(id, `sample.${tick}.status`, [result.code, result.stderr], [0, ""]);
            check(id, `sample.${tick}`, JSON.parse(result.stdout), value);
        }
    };
    const speed6 = driven(6, 1), free = { quantity: "free" };
    probe("v1-hold", file, 100, 49, [1, 1.5, 1.5].map(p => legacyForce(p, 0, speed6)));
    probe("v2-span", legacy("retime"), 140, 99, [legacyForce(0.8, 0, driven(8.5, 1.5)),
        legacyForce(1, 0, driven(8, 1)), legacyForce(1, 0, driven(8, 1))]);
    // V3 has one constant span, so its only seams are the range edges.
    probe("v3-constant", legacy("body-rates"), 100, 0,
        [sample("pitchRadPerSecond", 0, "yawRadPerSecond", 0, 1, driven(7.125, 2))]);
    const force = sample("normalG", 0.21904, "lateralG", -1.08928, 0.6, driven(10, 1));
    const geometry = sample("pitchRadPerMeter", -0.048, "yawRadPerMeter", 0.064, 0.06, driven(10, 1), "rollRadPerMeter");
    probe("v4-handoff", legacy("geometric-handoff"), 75, 19, [force, geometry, geometry]);
    writeFileSync(file, JSON.stringify(v5));
    probe("v5-centers", file, 4, 1, [1.75, 2.5, 3.5].map(p => legacyForce(p, 0, free)));
    // Extend the last free region so there is a tick after the transition.
    manual.length = 4;
    for (const lane of ["pitch", "yaw", "roll"]) {
        manual.lanes[lane][0].values.push(0);
        manual.lanes[lane][0].end = 4;
    }
    manual.lanes.speed[1].end = 4;
    writeFileSync(file, JSON.stringify(manual).replace('"values":[0.1,0.2,0.15,0]', '"values":[0.1,0.2,0.15,-0]'));
    probe("v6-free", file, 4, 1, [
        sample("pitchRadPerSecond", 0.2, "yawRadPerSecond", 0.4, 0.1, driven(7, 20)),
        sample("pitchRadPerSecond", 0.15, "yawRadPerSecond", 0.5, 0.2, free),
        sample("pitchRadPerSecond", -0, "yawRadPerSecond", 0, 0, free),
    ]);
}), 8_000);

test("solve reports the first tied noninitial extremum and exact evaluation diagnostic", () => temporary(file => {
    const id = "solve-extrema";
    const doc = JSON.parse(text(legacy("manual")));
    doc.initial = { position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: 1 };
    for (const lane of ["pitch", "yaw", "roll"]) doc.lanes[lane][0].values = [0, 0, 0];
    doc.lanes.speed = [{ start: 0, end: 3, quantity: "speedMps", values: [1, 2, 2], accelerationLimit: 100 }];
    writeFileSync(file, JSON.stringify(doc));
    const result = run("solve", file);
    check(id, "status", [result.code, result.stderr], [0, ""]);
    const range = (value: number) => ({ min: { value, tick: 0 }, max: { value, tick: 0 } });
    check(id, "solve", JSON.parse(result.stdout), {
        length: 3, endReason: "complete", endTick: 3, refusal: null,
        endpoint: { position: [0, 0, -Math.fround(0.045)], rotation: [0, 0, 0, 1], speed: 2,
            distance: Math.fround(0.045), omega: [0, 0, 0], a: 0 },
        extremes: { speed: { min: { value: 1, tick: 0 }, max: { value: 2, tick: 2 } },
            height: range(0), normal: range(1), lateral: range(0) },
    });
    const sampleResult = run("sample", file, "2");
    check(id, "scalar-limit.status", [sampleResult.code, sampleResult.stderr], [0, ""]);
    check(id, "scalar-limit.sample", JSON.parse(sampleResult.stdout),
        sample("pitchRadPerSecond", 0, "yawRadPerSecond", 0, 0, driven(2, 100)));
    const bad = JSON.parse(text(legacy("straight")));
    bad.spans[0].normal.push({ tick: 25, value: -1e308, ease: "hold" });
    writeFileSync(file, JSON.stringify(bad));
    check("nonfinite-refusal", "solve", run("solve", file), { code: 2, stdout: "",
        stderr: "evaluation error: normal discriminant: nonfinite refusal values (need 0, have -Infinity)\n" });
}), 2_000);

test("saved force rides serialize finite refusal but reject a nonfinite lateral payload", () => temporary(file => {
    const doc = JSON.parse(text(legacy("straight")));
    doc.constants = { g: 8, heartToCom: 1, mass: 1, friction: 0, drag: 0 };
    doc.initial.speed = 8;
    doc.spans[0].target[0].value = 8;
    // D = 64 - 32(n-1). At n=4, refusal is finite and no row is accepted.
    doc.spans[0].normal[0].value = 4;
    writeFileSync(file, JSON.stringify(doc));
    const result = run("solve", file);
    check("finite-refusal", "solve.status", [result.code, result.stderr], [0, ""]);
    const range = (value: number) => ({ min: { value, tick: 0 }, max: { value, tick: 0 } });
    check("finite-refusal", "solve.stdout", JSON.parse(result.stdout), {
        length: 100, endReason: "unsatisfiable", endTick: 0,
        refusal: { reason: "unsatisfiable", lane: "forces", tick: 0, quantity: "normal discriminant", need: 0, have: -32 },
        endpoint: { position: [0, 0, 0], rotation: [0, 0, 0, 1], speed: 8, distance: 0, omega: [0, 0, 0], a: 0 },
        extremes: { height: range(0), speed: range(8), normal: range(1), lateral: range(0) },
    });
    // Infinite discriminant and numerator yield NaN pitch, not a normal verdict.
    doc.constants.heartToCom = 1e308;
    doc.spans[0].normal[0].value = -2e307;
    writeFileSync(file, JSON.stringify(doc));
    check("lateral-overflow", "solve", run("solve", file), { code: 2, stdout: "",
        stderr: "evaluation error: lateral denominator × speed: nonfinite refusal values (need 0, have NaN)\n" });
}), 2_000);

test("observe distinguishes a query refusal, an evaluation failure and uncovered data", () => temporary(file => {
    const id = "observe-streams";
    const straight = JSON.parse(text(legacy("straight")));
    writeFileSync(file, JSON.stringify(straight));
    const gap = run("observe", file, "0", "--offset", "100");
    check(id, "uncovered.status", [gap.code, gap.stderr], [0, ""]);
    check(id, "uncovered.body", JSON.parse(gap.stdout), { length: 100, endTick: 100, endReason: "complete",
        refusal: null, tick: 0, offsetMeters: 100, observation: null });
    straight.initial.speed = -6;
    straight.spans[0].target[0].value = -6;
    writeFileSync(file, JSON.stringify(straight));
    check(id, "query refusal", run("observe", file, "0", "--offset", "1"), { code: 1, stdout: "",
        stderr: "nonzero offset requires a forward traversal (nonnegative speed and strictly increasing distance)\n" });
    straight.spans[0].normal[0].value = -1e308;
    writeFileSync(file, JSON.stringify(straight));
    check(id, "evaluation failure", run("observe", file, "0"), { code: 2, stdout: "",
        stderr: "evaluation error: normal discriminant: nonfinite refusal values (need 0, have -Infinity)\n" });
}), 2_000);
