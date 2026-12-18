import { expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createSavedRideReader, type SolvedRide } from "../../src/authoring/view-wasm";
import { TICK_FLOATS, TICK_LANES, laneOf } from "../../src/trajectory/trajectory";
import { POSE_FLOATS } from "../../src/path/path";

const root = resolve(import.meta.dir, "../..");
const authoring = "src/authoring/rust";
const kernel = "src/trajectory/kernel";
const controls = process.env.KEX_VIEW_WASM_MUTATION === "1";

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

if (controls) test("release reader selects execution ticks, falling back only for initial refusal", () => scratch(dir => {
    const read = createSavedRideReader(build(root, join(dir, "clean"), 9_000));
    const complete = pick(legacy, "endpoint"), refused = pick(legacy, "stalled");
    verify(read(complete.text), complete);
    verify(read(refused.text), refused);

    const source = join(dir, "mutant");
    for (const sub of [authoring, kernel]) {
        cpSync(join(root, sub), join(source, sub), { recursive: true,
            filter: path => path !== join(root, sub, "target") });
    }
    for (const file of ["legacy_keys.rs", "legacy_regions.rs"]) {
        cpSync(join(root, "src/authoring", file), join(source, "src/authoring", file));
    }
    // The published policy and execution rows agree in the release pins.
    // Mark only the execution's first packed speed; the path and header stay intact.
    const pack = "*slot = Row::pack(state, self.inputs[tick.saturating_sub(1)]);";
    replaceOnce(join(source, kernel, "execution.rs"), pack,
        `${pack}\n                if tick == 0 { slot.speed = 16.0; }`);
    const rows = complete.rows.slice();
    rows[TICK_LANES.speed] = 16;
    const marked = { ...complete, rows };
    const sentinel = createSavedRideReader(build(source, join(dir, "sentinel"), 9_000));
    verify(sentinel(complete.text), marked);
    verify(sentinel(refused.text), refused);

    replaceOnce(join(source, authoring, "src/bin/kexedit_view.rs"),
        "|execution| execution.execution().ticks(),",
        "|_| self.solved.prefix.trajectory.rows.as_slice(),");
    const policy = createSavedRideReader(build(source, join(dir, "policy"), 9_000));
    rejects(() => verify(policy(complete.text), marked), "v1 endpoint ticks row 0 speed: expected 16, got 15");
    verify(policy(refused.text), refused);
}), 30_000);

if (!controls) test("release reader: v1–v6 exact streams, diagnostics, retention and instance isolation", () => scratch(dir => {
    const module = build(root, join(dir, "target"), 52_000);
    const memory = new WebAssembly.Instance(module).exports.memory as WebAssembly.Memory;
    expect(memory.buffer).toBeInstanceOf(ArrayBuffer);
    const read = createSavedRideReader(module), other = createSavedRideReader(module);
    for (const pin of [...legacy, ...shaped, ...sampled]) {
        // The edited v5 oracle expects ops to have been applied to its input.
        if (pin.name === "edited") continue;
        if (pin.openError || pin.resolutionError) {
            rejects(() => read(pin.text), pin.openError ?? pin.resolutionError!, pin.name);
        } else if (pin.rows) verify(read(pin.text), pin);
    }
    const complete = pick(legacy, "endpoint"), seams = pick(sampled, "seams");
    const retained = read(complete.text), separate = other(seams.text);
    // The input alone exceeds the fresh instance's memory, forcing growth.
    verify(read(" ".repeat(memory.buffer.byteLength * 2) + seams.text), seams);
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
    verify(read(seams.text), seams);
}), 60_000);
