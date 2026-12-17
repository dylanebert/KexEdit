import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { openSavedRide, resolveRide, saveKex, solveRide, type SampledDocument } from "../../src/authoring/document";
import { frameQuat } from "../../src/path/path";
import { CHUNK, createRide, type Ride } from "../../src/trajectory/execution";
import { constants, RATE } from "../../src/trajectory/fixtures.fixture";
import type { Input, State } from "../../src/trajectory/integrator";
import { run } from "../../src/trajectory/policies";

const ROWS = 5000;
const angle = 0.3;
const initial: State = {
    position: [3, 40, -2],
    rotation: frameQuat(
        [0.6 * Math.cos(angle), Math.sin(angle), -0.8 * Math.cos(angle)],
        [-0.6 * Math.sin(angle), Math.cos(angle), 0.8 * Math.sin(angle)],
    ),
    speed: 20,
    distance: 0,
};
// Same resolved workload as execution.test.ts; its angular rates also seed the long document.
const inputs = (): Input[] => Array.from({ length: ROWS }, (_, i) => ({
    omega: [0.3 * Math.sin(i / 300), 0.5 * Math.cos(i / 500), 0.2 * Math.sin(i / 900)],
    a: 0.5 * Math.sin(i / 700),
}));

type Size = "short" | "long";
type Side = 0 | 1;

function documents(size: Size): [string, string] {
    if (size === "short") {
        const base = readFileSync("src/authoring/first-drop.kex", "utf8");
        const edit = openSavedRide(base);
        assert.equal(edit.version, 5);
        const shape = edit.transitions[1].shape;
        assert(shape.id === "bezier" && Array.isArray(shape.params));
        const [first, second] = shape.params;
        const changed = { ...shape, params: [first + 0.001, second] };
        edit.transitions[1] = { ...edit.transitions[1], shape: changed };
        return [base, saveKex(edit)];
    }
    const rows = inputs();
    const span = { start: 0, end: ROWS };
    const pitch = rows.map(r => r.omega[0]);
    const doc: SampledDocument = {
        version: 6, length: ROWS, constants,
        initial: { position: initial.position, rotation: initial.rotation, speed: initial.speed },
        lanes: {
            pitch: [{ ...span, quantity: "pitchRadPerSecond", values: pitch }],
            yaw: [{ ...span, quantity: "yawRadPerSecond", values: rows.map(r => r.omega[1]) }],
            roll: [{ ...span, quantity: "rollRadPerSecond", values: rows.map(r => r.omega[2]) }],
            speed: [{ ...span, quantity: "speedMps", values: rows.map(() => 20), accelerationLimit: 1 }],
        },
    };
    const base = saveKex(doc);
    pitch[3500] = 0.4;
    return [base, saveKex(doc)];
}

function fresh(text: string) {
    return solveRide(openSavedRide(text));
}

function accepted(text: string) {
    const source = resolveRide(openSavedRide(text));
    const result = run(source.initial, source.intents, source.rate, source.constants);
    assert.equal(result.refusal, undefined);
    assert.equal(result.history.inputs.length, source.length);
    return result.history.inputs;
}

function documentEdit(size: Size, texts: [string, string]) {
    const base = accepted(texts[0]);
    const edit = accepted(texts[1]);
    const row = base.findIndex((input, i) => !Object.is(input.a, edit[i].a) ||
        input.omega.some((value, axis) => !Object.is(value, edit[i].omega[axis])));
    assert.equal(row, size === "short" ? 325 : 3500, "first changed accepted row");
    return { row, restart: size === "short" ? 0 : 3, suffix: [base.slice(row), edit.slice(row)] as const };
}

function directRide(rows: Input[]) {
    const ride = createRide({ ticks: Math.ceil((ROWS + 1) / CHUNK), poses: 4, constants, rate: RATE });
    ride.setInitial(initial);
    ride.setInputs(rows);
    ride.pass();
    return ride;
}

function directEdit(row: number) {
    const base = inputs();
    const replacement: Input = { omega: [0.4, -0.1, 0.3], a: -0.25 + base[row].a };
    const suffix = [[base[row]], [replacement]] as const;
    return { ride: directRide(base), row, restart: row === 3500 ? 3 : 1, suffix };
}

const bytes = (v: Float32Array | Float64Array) => Buffer.from(v.buffer, v.byteOffset, v.byteLength);

function sameOutput(actual: Ride, expected: Ride, label: string) {
    const a = actual.trajectory(), b = expected.trajectory();
    const x = actual.path().path, y = expected.path().path;
    assert.deepEqual(a.header, b.header, `${label}: tick header`);
    assert.deepEqual(x.header, y.header, `${label}: path header`);
    for (const [field, lhs, rhs] of [["ticks", a.ticks, b.ticks], ["boundaries", actual.boundaries(), expected.boundaries()],
        ["poses", x.poses, y.poses]] as const) {
        assert(bytes(lhs).equals(bytes(rhs)), `${label}: ${field} differ from fresh bytes`);
    }
}

function changedPath(before: Buffer, ride: Ride, label: string) {
    assert(!before.equals(bytes(ride.path().path.poses)), `${label}: no-op, published poses did not change`);
}

function editPass(ride: Ride, row: number, suffix: readonly Input[]) {
    ride.editInputs(row, suffix);
    return ride.pass();
}

function check(noOp: boolean) {
    for (const size of ["short", "long"] as const) {
        const texts = documents(size);
        const { row, restart, suffix } = documentEdit(size, texts);
        const base = fresh(texts[0]), edited = fresh(texts[1]);
        assert(base.ride && edited.ride);
        assert.equal(base.refusal, undefined);
        assert.equal(edited.refusal, undefined);
        const initialPoses = Buffer.from(bytes(base.ride.path().path.poses));
        changedPath(initialPoses, edited.ride, `${size} fresh edit`);
        const pass = editPass(base.ride, row, suffix[noOp ? 0 : 1]);
        assert.equal(pass.restart, restart, `${size}: restart`);
        assert.equal(pass.generation, 2, `${size}: generation`);
        changedPath(initialPoses, base.ride, `${size} incremental edit`);
        sameOutput(base.ride, edited.ride, `${size} incremental edit`);
        assert.equal(editPass(base.ride, row, suffix[0]).restart, restart);
        sameOutput(base.ride, fresh(texts[0]).ride!, `${size} incremental restore`);
    }
    for (const row of [3500, 2047]) {
        const { ride, restart, suffix } = directEdit(row);
        const before = Buffer.from(bytes(ride.path().path.poses));
        const pass = editPass(ride, row, suffix[1]);
        assert.equal(pass.restart, restart, `direct row ${row}: restart`);
        assert.equal(pass.generation, 2, `direct row ${row}: generation`);
        changedPath(before, ride, `direct row ${row}`);
        const edited = inputs();
        edited[row] = suffix[1][0];
        sameOutput(ride, directRide(edited), `direct row ${row}`);
        assert.equal(editPass(ride, row, suffix[0]).restart, restart);
        sameOutput(ride, directRide(inputs()), `direct restore row ${row}`);
    }
    console.log("Workload edits changed poses and matched fresh execution; restart controls passed.");
}

const cases = ["short-full", "short-edited-full", "short-incremental", "long-full", "long-edited-full", "long-incremental", "long-direct"] as const;

function measure(name: typeof cases[number]) {
    const size = name.startsWith("short-") ? "short" : "long";
    const texts = name === "long-direct" ? undefined : documents(size);
    let timed: (side: Side) => number;
    if (name.endsWith("-full")) {
        const text = texts![name.endsWith("-edited-full") ? 1 : 0];
        timed = () => {
            const start = performance.now();
            const result = fresh(text);
            const elapsed = performance.now() - start;
            assert(result.ride && result.refusal === undefined && result.trajectory.header.endTick === result.length);
            return elapsed;
        };
    } else {
        const { ride, row, restart, suffix } = texts
            ? { ride: fresh(texts[0]).ride!, ...documentEdit(size, texts) }
            : directEdit(3500);
        let generation = 1;
        timed = side => {
            const start = performance.now();
            const pass = editPass(ride, row, suffix[side]);
            const elapsed = performance.now() - start;
            assert.equal(pass.generation, ++generation);
            assert.equal(pass.restart, restart);
            return elapsed;
        };
    }
    const warmup = 60, count = 240;
    for (let i = 0; i < warmup; i++) timed(i % 2 === 0 ? 1 : 0);
    const samples: number[] = [];
    const start = performance.now();
    for (let i = 0; i < count; i++) samples.push(timed(i % 2 === 0 ? 1 : 0));
    const batchMs = performance.now() - start;
    samples.sort((a, b) => a - b);
    console.log(JSON.stringify({
        name, warmup, count,
        p50Ms: samples[Math.ceil(0.50 * count) - 1],
        p95Ms: samples[Math.ceil(0.95 * count) - 1],
        opsPerSec: count * 1000 / batchMs,
        peakRssKiB: process.resourceUsage().maxRSS,
    }));
}

const mode = process.argv[2];
if (mode === "check" || mode === "check-no-op") check(mode === "check-no-op");
else {
    const name = cases.find(c => c === mode);
    assert(name, `expected check, check-no-op or one of ${cases.join(", ")}`);
    measure(name);
}
