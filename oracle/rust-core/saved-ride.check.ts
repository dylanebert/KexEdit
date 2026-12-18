import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
const authoring = "src/authoring/rust";
const kernel = "src/trajectory/kernel";
const cargo = ["cargo", "test", "--locked", "--release", "--manifest-path",
    `${authoring}/Cargo.toml`, "--features", "motion"];
const legacy = Bun.env.KEX_LEGACY_MOTION_MUTATION === "1";
const v5 = Bun.env.KEX_V5_MOTION_MUTATION === "1";
const v6 = Bun.env.KEX_V6_MOTION_MUTATION === "1";

function run(cwd: string, args: string[], timeout: number) {
    const isolated = cwd !== root;
    // The shared suite can be the first authoring Cargo invocation on CI.
    // Only scratch mutations require a populated cache and no network.
    const result = Bun.spawnSync([...cargo, ...(isolated ? ["--offline"] : []), "--test", ...args], {
        cwd, timeout,
        ...(isolated ? { env: { ...process.env, CARGO_TARGET_DIR: join(cwd, "target") } } : {}),
    });
    return { code: result.exitCode, out: result.stdout.toString() + result.stderr.toString() };
}

function mutation(version: string, target: string, file: string, needle: string, replacement: string,
    testName: string, diagnostic: string) {
    const scratch = mkdtempSync(join(tmpdir(), `kex-${version}-motion-`));
    try {
        for (const dir of [authoring, kernel]) {
            cpSync(join(root, dir), join(scratch, dir), { recursive: true,
                filter: path => path !== join(root, dir, "target") });
        }
        for (const path of ["src/authoring/legacy_keys.rs", "src/authoring/legacy_regions.rs"]) {
            cpSync(join(root, path), join(scratch, path));
        }
        mkdirSync(join(scratch, "oracle/rust-core"), { recursive: true });
        const fixture = `oracle/rust-core/${version}-motion-reference.jsonl`;
        cpSync(join(root, fixture), join(scratch, fixture));
        const path = join(scratch, file);
        const source = readFileSync(path, "utf8");
        expect(source.split(needle)).toHaveLength(2);
        writeFileSync(path, source.replace(needle, replacement));
        const result = run(scratch, [target, testName, "--", "--exact"], 9_000);
        expect(result.code, result.out).toBe(101);
        expect(result.out).toContain(diagnostic);
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}

if (legacy) test("native v4: reversing the geometry yaw changes the handoff at tick 7", () => {
    mutation("v1-v4", "legacy_ride", `${authoring}/src/legacy_ride.rs`,
        "Handoff::Geometry([\n                                pitch_rad_per_meter,\n                                yaw_rad_per_meter,",
        "Handoff::Geometry([\n                                pitch_rad_per_meter,\n                                -yaw_rad_per_meter,",
        "handoffs", "v4-handoffs yaw sample tick 7 value");
}, 10_000);
if (v5) test("native v5: omitting the rail offset changes the edited march", () => {
    mutation("v5", "shaped_ride", `${authoring}/src/ride.rs`, "heart_to_rail: constants.heart_to_rail,",
        "heart_to_rail: None,", "edited", "edited trajectory row 0 acceleration");
}, 10_000);
if (v6) test("native v6: shifting the vector limit changes tick 3 at the speed seam", () => {
    mutation("v6", "sampled_ride", `${kernel}/prescriptions.rs`, "accel: accel.at(offset),",
        "accel: accel.at(match accel { Samples::PerTick(values) => (offset + 1).min(values.len() - 1), _ => offset }),",
        "seams", "seams resolved tick 3 speed acceleration limit");
}, 10_000);
if (!legacy && !v5 && !v6) {
    test("native v1–v4: saved documents reach samples, resolution and evaluation", () => {
        const result = run(root, ["legacy_ride"], 55_000);
        expect(result.code, result.out).toBe(0);
    }, 60_000);

    test("native v5: saved documents reach sampled regions and motion", () => {
        const result = run(root, ["shaped_ride"], 55_000);
        expect(result.code, result.out).toBe(0);
    }, 60_000);

    test("native v6: saved documents reach samples, resolution and evaluation", () => {
        const result = run(root, ["sampled_ride"], 29_000);
        expect(result.code, result.out).toBe(0);
    }, 30_000);

    test("standalone WASM links the v5 pipeline without oracle features or imports", () => {
        const result = run(root, ["shaped_ride", "--target", "wasm32-unknown-unknown", "--no-run", "--message-format=json"], 55_000);
        expect(result.code, result.out).toBe(0);
        const artifact = result.out.split("\n").filter(line => line.startsWith("{"))
            .map(line => JSON.parse(line))
            .find(row => row.reason === "compiler-artifact" && row.target.name === "shaped_ride");
        expect(artifact?.executable).toEndWith(".wasm");
        const module = new WebAssembly.Module(readFileSync(artifact.executable));
        expect(WebAssembly.Module.imports(module)).toEqual([]);
        expect(WebAssembly.Module.exports(module).map(entry => entry.name)).toContain("main");
    }, 60_000);
}
