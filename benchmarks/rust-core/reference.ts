import assert from "node:assert/strict";
import { openSavedRide, resolveRide, solveRide } from "../../src/authoring/document";
import { CHUNK, createRide, type Ride } from "../../src/trajectory/execution";
import { constants, RATE } from "../../src/trajectory/fixtures.fixture";
import type { Input } from "../../src/trajectory/integrator";
import { run } from "../../src/trajectory/policies";
import { ROWS, directReplacement, documents, initial, inputs, type Side, type Size } from "./workloads";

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
    const replacement = directReplacement(base[row]);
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
