import { expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSavedRideReader, type SolvedRide } from "../../src/authoring/view-wasm";
import { TICK_FLOATS, TICK_LANES, laneOf } from "../../src/trajectory/trajectory";
import { POSE_FLOATS } from "../../src/path/path";
import { openSavedRide, readPrescriptions } from "../../src/authoring/document";
import { projectLanes } from "../../src/timeline/lanes";
import { observationSeries } from "../../src/timeline/observations";
import { bendDistance, bendDocument, bendObservation } from "../../src/trajectory/observation.fixture";
import { observeTrajectory } from "../../src/trajectory/observe";

const root = resolve(import.meta.dir, "../..");
const authoring = "src/authoring/rust";
const kernel = "src/trajectory/kernel";
const controls = process.env.KEX_VIEW_WASM_MUTATION === "1";
const stage2 = process.env.KEX_VIEW_WASM_STAGE2;

type Patch = [number, number | "-0"][];
interface MotionPin {
    name: string;
    text: string;
    length: number;
    header: SolvedRide["trajectory"]["header"];
    rows: number[];
    refusal: SolvedRide["refusal"] | null;
    path: { header: NonNullable<SolvedRide["path"]>["path"]["header"]; poses: number[] } | null;
    openError?: string;
    resolutionError?: string;
}
interface ReleasePin { version: number; name: string; execution: Patch | null; policy: Patch; path: Patch }
function pins<T>(name: string): T[] {
    return readFileSync(join(import.meta.dir, `${name}-reference.jsonl`), "utf8").trimEnd()
        .split("\n").map(line => JSON.parse(line));
}
const legacy = pins<MotionPin>("v1-v4-motion");
const shaped = pins<MotionPin>("v5-motion");
const sampled = pins<MotionPin>("v6-motion");
const release = pins<ReleasePin>("saved-ride-release");
const pick = (fixtures: MotionPin[], name: string) => fixtures.find(p => p.name === name)!;

function build(cwd: string, target: string, timeout: number): WebAssembly.Module {
    const cargo = Bun.spawnSync(["cargo", "build", "--locked", "--release", "--target", "wasm32-unknown-unknown",
        "--manifest-path", `${authoring}/Cargo.toml`, "--features", "view", "--bin", "kexedit_view",
        "--target-dir", target], { cwd, timeout });
    expect(cargo.exitCode, cargo.stderr.toString()).toBe(0);
    const wasm = new WebAssembly.Module(readFileSync(join(target, "wasm32-unknown-unknown/release/kexedit_view.wasm")));
    expect(WebAssembly.Module.imports(wasm)).toEqual([]);
    return wasm;
}

function scratch(check: (dir: string) => void) {
    const dir = mkdtempSync(join(tmpdir(), "kex-view-wasm-"));
    try { check(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

function packed(actual: Float32Array, rows: number[], patches: Patch, label: string,
    stride: number, field: (lane: number) => string) {
    const expected = Float32Array.from(rows);
    for (const [i, value] of patches) expected[i] = Number(value);
    expect(actual.length, `${label} lane count`).toBe(expected.length);
    for (let i = 0; i < actual.length; i++) {
        if (!Object.is(actual[i], expected[i])) {
            throw new Error(`${label} row ${Math.floor(i / stride)} ${field(i % stride)}: expected ${expected[i]}, got ${actual[i]}`);
        }
    }
}

function rejects(run: () => unknown, diagnostic: string, label = diagnostic) {
    let error: unknown;
    try { run(); } catch (cause) { error = cause; }
    expect(error, label).toBeInstanceOf(Error);
    expect((error as Error).message, label).toBe(diagnostic);
}

function verify(actual: SolvedRide, pin: MotionPin) {
    const { version, constants } = JSON.parse(pin.text);
    const expected = release.find(p => p.version === version && p.name === pin.name)!;
    const label = `v${version} ${pin.name}`;
    expect(actual.version, `${label} version`).toBe(version);
    expect(actual.length, `${label} length`).toBe(pin.length);
    // JSON.stringify in the reference capture drops the sign of zero.
    const header = { ...pin.header, constants: { ...pin.header.constants } };
    for (const key of Object.keys(header.constants) as (keyof typeof header.constants)[]) {
        if (Object.is(constants[key], -0)) header.constants[key] = -0;
    }
    expect(actual.trajectory.header, `${label} header`).toEqual(header);
    expect(actual.refusal, `${label} refusal`).toEqual(pin.refusal ?? undefined);
    packed(actual.trajectory.ticks, pin.rows, expected.execution ?? expected.policy, `${label} ticks`, TICK_FLOATS, laneOf);
    if (pin.path) {
        expect(actual.path?.generation, `${label} generation`).toBe(1);
        expect(actual.path?.path.header, `${label} path header`).toEqual(pin.path.header);
        packed(actual.path!.path.poses, pin.path.poses, expected.path, `${label} path`, POSE_FLOATS,
            k => ["x", "y", "z", "w", "qx", "qy", "qz", "qw"][k]);
    } else expect(actual.path, `${label} initial-only path`).toBeUndefined();
}

function replaceOnce(file: string, needle: string, replacement: string) {
    const original = readFileSync(file, "utf8");
    expect(original.split(needle), file).toHaveLength(2);
    writeFileSync(file, original.replace(needle, replacement));
}

function copySource(dir: string) {
    const source = join(dir, "mutant");
    for (const sub of [authoring, kernel]) {
        cpSync(join(root, sub), join(source, sub), { recursive: true,
            filter: path => path !== join(root, sub, "target") });
    }
    for (const file of ["legacy_keys.rs", "legacy_regions.rs"]) {
        cpSync(join(root, "src/authoring", file), join(source, "src/authoring", file));
    }
    return source;
}

if (controls) test("release reader selects execution ticks, falling back only for initial refusal", () => scratch(dir => {
    const read = createSavedRideReader(build(root, join(dir, "clean"), 9_000));
    const complete = pick(legacy, "endpoint"), refused = pick(legacy, "stalled");
    verify(read(complete.text), complete);
    verify(read(refused.text), refused);

    const source = copySource(dir);
    // The published policy and execution rows agree in the release pins.
    // Mark only the execution's first packed speed; the path and header stay intact.
    const pack = "*slot = Row::pack(state, self.inputs[tick.saturating_sub(1)]);";
    replaceOnce(join(source, kernel, "execution.rs"), pack,
        `${pack}\n                if tick == 0 { slot.speed = 16.0; }`);
    const rows = complete.rows.slice();
    rows[TICK_LANES.speed] = 16;
    const marked = { ...complete, rows };
    const sentinel = createSavedRideReader(build(source, join(dir, "sentinel"), 9_000));
    const published = sentinel(complete.text);
    verify(published, marked);
    expect(published.observe()(0)?.speedMps).toBe(16);
    published.dispose();
    verify(sentinel(refused.text), refused);

    replaceOnce(join(source, authoring, "src/bin/kexedit_view.rs"),
        "|execution| execution.execution().ticks(),",
        "|_| self.solved.prefix.trajectory.rows.as_slice(),");
    const policy = createSavedRideReader(build(source, join(dir, "policy"), 9_000));
    rejects(() => verify(policy(complete.text), marked), "v1 endpoint ticks row 0 speed: expected 16, got 15");
    verify(policy(refused.text), refused);
}), 30_000);

function analyticOffset(ride: SolvedRide) {
    for (const [tick, station] of [[10, 0.255], [40, 0.255], [25, 0.25]]) {
        const now = tick / 100;
        const offset = bendDistance(station) - bendDistance(now);
        const sample = ride.observe(offset)(tick);
        const expected = { ...bendObservation(now, station),
            longitudinal: 2 + (6 / 13) * (1 - Math.cos(Math.sqrt(13) * station)) };
        for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
            if (sample === null || Math.abs(sample[key] - expected[key]) > 5e-7 || !Number.isFinite(sample[key])) {
                throw new Error(`analytic station ${station}, tick ${tick}: incorrect ${key}`);
            }
        }
    }
}

const bend = JSON.stringify(bendDocument);

function focused(read: ReturnType<typeof createSavedRideReader>) {
    const seams = read(pick(sampled, "seams").text.replace('"values":[0.3,0.4]', '"values":[-0.0,0.4]'));
    expect(seams.lanes.pitch[1]).toEqual({ start: 2, end: 4, quantity: "pitchRadPerSecond", values: [-0, 0.4] });
    expect(Object.is((seams.lanes.pitch[1] as { values: readonly number[] }).values[0], -0)).toBe(true);
    const preview = projectLanes(seams.lanes);
    expect(preview[3].map(span => [span.start, span.end, span.kind])).toEqual([[0, 3, "sampled"], [3, 6, "sampled"], [6, 9, "free"]]);
    expect(preview[3][1]).toMatchObject({ accelerationLimit: [2, 3, 4] });
    expect(preview[0][1]).toMatchObject({ curve: [{ tick: 2.5, y: 1 }, { tick: 3.5, y: 0 }] });

    const short = read(pick(shaped, "refused").text);
    expect(short.trajectory.header.endTick).toBe(2);
    expect(short.lanes.pitch).toEqual([
        { start: 0, end: 2, quantity: "normalG", value: 1 },
        { start: 2, end: 3, quantity: "normalG", values: [-49.5], transition: true },
        { start: 3, end: 8, quantity: "normalG", value: -100 },
    ]);
    expect(projectLanes(short.lanes)[0].map(span => span.kind)).toEqual(["hold", "transition", "hold"]);
    const reference = short.observe(-0);
    expect(reference(2)?.speedMps).toBeGreaterThan(0);
    expect(reference(3)).toBeNull();
    expect(reference(1.5)).toBeNull();
    expect(short.observe(1)(2)).toBeNull();
    const stalled = read(pick(legacy, "stalled").text);
    expect(stalled.observe()(0)).toBeNull();
    const reverse = read(pick(legacy, "refused").text);
    expect(reverse.observe()(0)?.speedMps).toBe(-5);
    expect(() => reverse.observe(1)).toThrow("forward traversal");
    expect(() => short.observe(Infinity)).toThrow("offset: expected finite meters");

    const bent = read(bend);
    analyticOffset(bent);
    const launch = read(JSON.stringify({ ...bendDocument, initial: { ...bendDocument.initial, speed: 0 } }));
    const station = launch.trajectory.ticks[TICK_FLOATS + TICK_LANES.distance];
    expect(launch.observe(station)(0)?.speedMps).toBe(0);
    expect(launch.observe(-station)(1)).toBeNull();
    for (const ride of [seams, short, stalled, reverse, bent, launch]) ride.dispose();
}

if (stage2 === "narrow" || stage2 === "control") test("release lanes and retained stations at seams and refusals", () => scratch(dir => {
    focused(createSavedRideReader(build(root, join(dir, "target"), 25_000)));
    if (stage2 === "control") {
        const source = copySource(dir);
        replaceOnce(join(source, authoring, "src/bin/kexedit_view.rs"),
            "o.roll_rad_per_second,", "o.roll_rad_per_second + 1.0,");
        const wrong = createSavedRideReader(build(source, join(dir, "wrong"), 13_000));
        const mutated = wrong(bend);
        rejects(() => analyticOffset(mutated), "analytic station 0.255, tick 10: incorrect rollRadPerSecond");
        mutated.dispose();
    }
}), 30_000);

function compareLanes(ride: SolvedRide, pin: MotionPin) {
    const expected = readPrescriptions(openSavedRide(pin.text)).lanes;
    for (const key of ["pitch", "yaw", "roll", "speed"] as const) {
        const label = `${pin.name} ${key}`;
        expect(ride.lanes[key], label).toHaveLength(expected[key].length);
        for (const [i, region] of expected[key].entries()) {
            const nearly = (value: number) => value === 0 ? value : expect.closeTo(value, 12);
            const actual = ride.lanes[key][i];
            // Bounds are integer indices. Their zero is canonical; values retain their sign.
            expect(actual, `${label} region ${i}`).toEqual({ ...region, start: region.start || 0,
                ...("values" in region ? { values: region.values.map(nearly) } : {}),
                ...("value" in region ? { value: nearly(region.value) } : {}),
                ...("accelerationLimit" in region && typeof region.accelerationLimit !== "number"
                    ? { accelerationLimit: region.accelerationLimit.map(nearly) } : {}),
            });
        }
    }
}

function compareObservations(ride: SolvedRide, label: string) {
    for (const offset of [0, 0.05, -0.08]) {
        let expected;
        try { expected = observeTrajectory(ride.trajectory, offset); } catch (error) {
            rejects(() => ride.observe(offset), (error as Error).message, `${label} offset ${offset}`);
            continue;
        }
        const read = ride.observe(offset);
        const series = observationSeries(read);
        for (let tick = 0; tick <= ride.trajectory.header.endTick + 1; tick++) {
            const sample = expected(tick), actual = read(tick);
            const where = `${label} offset ${offset} tick ${tick}`;
            if (sample === null) expect(actual, where).toBeNull();
            else expect(actual, where).toEqual(Object.fromEntries(Object.entries(sample).map(([key, value]) =>
                [key, value === 0 ? value : expect.closeTo(value, 10)])));
            expect(series.roll.valueAt(tick), where).toBe(actual?.rollRadPerSecond ?? null);
        }
    }
}

if (!controls && !stage2) test("release reader: v1–v6 exact streams, lanes, observations, diagnostics and ownership", () => scratch(dir => {
    const artifact = process.env.KEXEDIT_VIEW_ARTIFACT;
    const module = artifact ? new WebAssembly.Module(readFileSync(artifact)) : build(root, join(dir, "target"), 52_000);
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const memory = new WebAssembly.Instance(module).exports.memory as WebAssembly.Memory;
    expect(memory.buffer).toBeInstanceOf(ArrayBuffer);
    const read = createSavedRideReader(module), other = createSavedRideReader(module);
    focused(read);
    for (const pin of [...legacy, ...shaped, ...sampled]) {
        // The edited v5 oracle expects ops to have been applied to its input.
        if (pin.name === "edited") continue;
        if (pin.openError || pin.resolutionError) {
            rejects(() => read(pin.text), pin.openError ?? pin.resolutionError!, pin.name);
        } else if (pin.rows) {
            const ride = read(pin.text);
            verify(ride, pin);
            compareLanes(ride, pin);
            compareObservations(ride, pin.name);
            ride.dispose();
        }
    }
    const complete = pick(legacy, "endpoint"), seams = pick(sampled, "seams");
    const retained = read(complete.text), separate = other(seams.text);
    const prepared = retained.observe(-0.08);
    const expected = prepared(1);
    expect(expected?.speedMps).toBeGreaterThan(0);
    // The input alone exceeds the fresh instance's memory, forcing growth.
    const grown = read(" ".repeat(memory.buffer.byteLength * 2) + seams.text);
    verify(grown, seams);
    grown.dispose();
    rejects(() => read("{"), "ride document JSON: malformed JSON text");
    rejects(() => read('{"\\uD800":1,"\\uD800":2}'), "ride document root.\uD800: duplicate JSON member");
    rejects(() => read('{"version":1,"version":6}'), "ride document root.version: duplicate JSON member");
    const compact = JSON.parse(pick(shaped, "driven").text);
    compact.initial.speed = 0;
    compact.length = 2_472_960;
    rejects(() => read(JSON.stringify(compact)), "ride intents: cannot materialize 2472960 ticks");
    const recovered = read(seams.text);
    verify(recovered, seams);
    verify(retained, complete);
    verify(separate, seams);
    recovered.trajectory.ticks.fill(0);
    recovered.path!.path.poses.fill(0);
    verify(separate, seams);
    const last = read(seams.text);
    verify(last, seams);
    retained.trajectory.ticks.fill(0);
    expect(retained.observe(-0.08)(1)).toEqual(expected);
    retained.dispose();
    retained.dispose();
    expect(() => retained.observe()).toThrow("saved-ride publication is disposed");
    expect(prepared(1)).toEqual(expected);
    compareLanes(retained, complete);
    compareObservations(separate, "isolated");
    compareObservations(last, "replacement");
    for (const ride of [separate, last, recovered]) ride.dispose();
}), 60_000);
