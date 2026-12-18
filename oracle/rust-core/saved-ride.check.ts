import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
const authoring = "src/authoring/rust";
const kernel = "src/trajectory/kernel";
const cargo = ["--locked", "--release", "--manifest-path",
    `${authoring}/Cargo.toml`, "--features", "motion"];
const legacy = Bun.env.KEX_LEGACY_MOTION_MUTATION === "1";
const v5 = Bun.env.KEX_V5_MOTION_MUTATION === "1";
const v6 = Bun.env.KEX_V6_MOTION_MUTATION === "1";
const release = Bun.env.KEX_SAVED_RIDE_RELEASE_MUTATION === "1";
const signedZero = Bun.env.KEX_SAVED_SAMPLE_ZERO_MUTATION === "1";
const legacyPin = Bun.env.KEX_SAVED_SAMPLE_PIN_MUTATION === "1";
const capacity = Bun.env.KEX_SAVED_CAPACITY_MUTATION === "1";
const suite = "saved_ride_release";

function run(cwd: string, command: "build" | "test", args: string[], timeout: number) {
    const isolated = cwd !== root;
    // The shared suite can be the first authoring Cargo invocation on CI.
    // Only scratch mutations require a populated cache and no network.
    const result = Bun.spawnSync(["cargo", command, ...cargo, ...(isolated ? ["--offline"] : []), ...args], {
        cwd, timeout,
        ...(isolated ? { env: { ...process.env, CARGO_TARGET_DIR: join(cwd, "target") } } : {}),
    });
    return { code: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

function inMutatedTree(file: string, needle: string, replacement: string, check: (cwd: string) => void) {
    const scratch = mkdtempSync(join(tmpdir(), "kex-saved-ride-mutation-"));
    try {
        for (const dir of [authoring, kernel]) {
            cpSync(join(root, dir), join(scratch, dir), { recursive: true,
                filter: path => path !== join(root, dir, "target") });
        }
        for (const path of ["src/authoring/legacy_keys.rs", "src/authoring/legacy_regions.rs"]) {
            cpSync(join(root, path), join(scratch, path));
        }
        mkdirSync(join(scratch, "oracle/rust-core"), { recursive: true });
        for (const name of ["v1-v4-motion", "v5-motion", "v6-motion", "saved-ride-release", "saved-samples"]) {
            const fixture = `oracle/rust-core/${name}-reference.jsonl`;
            cpSync(join(root, fixture), join(scratch, fixture));
        }
        const path = join(scratch, file);
        const source = readFileSync(path, "utf8");
        expect(source.split(needle)).toHaveLength(2);
        writeFileSync(path, source.replace(needle, replacement));
        check(scratch);
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}

function mutation(target: string, file: string, needle: string, replacement: string,
    testName: string, diagnostic: string) {
    inMutatedTree(file, needle, replacement, cwd => {
        const result = run(cwd, "test", ["--test", target, testName, "--", "--exact"], 9_000);
        expect(result.code, result.stdout + result.stderr).toBe(101);
        expect(result.stdout).toContain(diagnostic);
    });
}

function buildSuite(cwd: string, timeout: number, wasm: boolean): string {
    const result = run(cwd, "build", ["--example", suite, "--message-format=json-render-diagnostics",
        ...(wasm ? ["--target", "wasm32-unknown-unknown"] : [])], timeout);
    expect(result.code, result.stderr).toBe(0);
    const artifact = result.stdout.split("\n").filter(line => line.startsWith("{"))
        .map(line => JSON.parse(line))
        .find(row => row.reason === "compiler-artifact" && row.target.name === suite && row.executable);
    expect(artifact?.executable).toBeString();
    return artifact.executable;
}

function wasmSuite(cwd: string, timeout: number, seamOnly = 0) {
    const artifact = buildSuite(cwd, timeout, true);
    expect(artifact).toEndWith(".wasm");
    const module = new WebAssembly.Module(readFileSync(artifact));
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    const { memory, run_saved_rides, saved_ride_error } = new WebAssembly.Instance(module).exports as {
        memory: WebAssembly.Memory;
        run_saved_rides(seamOnly: number): void;
        saved_ride_error(): bigint;
    };
    try {
        run_saved_rides(seamOnly);
    } catch (cause) {
        const error = BigInt.asUintN(64, saved_ride_error());
        const start = Number(error & 0xffffffffn), length = Number(error >> 32n);
        const diagnostic = new TextDecoder().decode(new Uint8Array(memory.buffer, start, length));
        throw new Error(`WASM ${diagnostic || "trapped without a Rust diagnostic"}`, { cause });
    }
}

if (release) test("WASM v6 reports the first changed field at the document-to-motion seam", () => {
    inMutatedTree(`${authoring}/src/sampled_ride.rs`, "accel: limits(acceleration_limit),",
        "accel: Samples::Scalar(limits(acceleration_limit).at(0)),", cwd => {
            expect(() => wasmSuite(cwd, 13_000, 1)).toThrow(
                /WASM .*v6 seams resolved tick 4 speed acceleration limit/s);
        });
}, 15_000);

if (legacy) test("native v4: reversing the geometry yaw changes the handoff at tick 7", () => {
    mutation("legacy_ride", `${authoring}/src/legacy_ride.rs`,
        "Handoff::Geometry([\n                                pitch_rad_per_meter,\n                                yaw_rad_per_meter,",
        "Handoff::Geometry([\n                                pitch_rad_per_meter,\n                                -yaw_rad_per_meter,",
        "handoffs", "v4-handoffs yaw sample tick 7 value");
}, 10_000);
if (v5) test("native v5: omitting the rail offset changes the edited march", () => {
    mutation("shaped_ride", `${authoring}/src/ride.rs`, "heart_to_rail: constants.heart_to_rail,",
        "heart_to_rail: None,", "edited", "edited trajectory row 0 acceleration");
}, 10_000);
if (v6) test("native v6: shifting the vector limit changes tick 3 at the speed seam", () => {
    mutation("sampled_ride", `${kernel}/prescriptions.rs`, "accel: accel.at(offset),",
        "accel: accel.at(match accel { Samples::PerTick(values) => (offset + 1).min(values.len() - 1), _ => offset }),",
        "seams", "seams resolved tick 3 speed acceleration limit");
}, 10_000);
if (signedZero) test("WASM detects the sign change in a stored raw sample", () => {
    inMutatedTree(`${authoring}/src/sampled_ride.rs`, "value: values[offset()?],",
        "value: values[offset()?] + 0.0,", cwd => {
            expect(() => wasmSuite(cwd, 9_000, 2)).toThrow(
                /WASM .*v6 vertical stop tick 2 pitch: expected -0\.0, got 0\.0/s);
        });
}, 10_000);
if (legacyPin) test("native and WASM detect a one-ULP change in the v2 tick 18 speed pin", () => {
    inMutatedTree("src/authoring/legacy_keys.rs", "return Ok(hit.value);",
        "return Ok(if tick == 18 { hit.value.next_up() } else { hit.value });", cwd => {
            const diagnostic = "v2 transitions tick 18 speed target: expected 19.0, got 19.000000000000004";
            const native = Bun.spawnSync([buildSuite(cwd, 9_000, false)], { cwd, timeout: 1_000 });
            expect(native.exitCode).toBe(101);
            expect(native.stderr.toString()).toContain(diagnostic);
            expect(() => wasmSuite(cwd, 9_000, 2)).toThrow(diagnostic);
        });
}, 20_000);
if (capacity) test("native v5 detects a physical verdict in place of saved solve capacity", () => {
    // Simulate checking the first intent before enforcing capacity. Evaluate
    // only that intent in the scratch build, never the unsupported length.
    mutation("shaped_ride", `${authoring}/src/shaped_ride.rs`,
        "prescriptions::check_intent_capacity(document.length as u64)\n        .map_err(|error| error.to_string())?;",
        `if prescriptions::check_intent_capacity(document.length as u64).is_err() {
            use kexedit_trajectory_kernel::policy::{Energy, Intent, Shape};
            return evaluate_ride(&document.state, 1.0, &[Intent {
                shape: Shape::Forces { normal: 1.0, lateral: 0.0, roll: 0.0 },
                energy: Energy::Driven { target: 7.0, accel: 2.0 },
            }]);
        }`, "saved_solve_capacity_precedes_tick_zero_refusal",
        "compact v5 solve at the first unsupported length must report capacity, not a physical verdict");
}, 15_000);
if (!legacy && !v5 && !v6 && !release && !signedZero && !legacyPin && !capacity) {
    test("native release v1–v6: raw saved rides through motion and queries", () => {
        const artifact = buildSuite(root, 55_000, false);
        const result = Bun.spawnSync([artifact], { cwd: root, timeout: 4_000 });
        expect(result.exitCode, `native ${result.stderr.toString()}`).toBe(0);
    }, 60_000);

    test("standalone import-free WASM release v1–v6: raw saved rides through motion and queries", () => {
        wasmSuite(root, 55_000);
    }, 60_000);
}
