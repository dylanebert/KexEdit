import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
const authoring = "src/authoring/rust";
const kernel = "src/trajectory/kernel";
const fixture = "oracle/rust-core/v5-motion-reference.jsonl";
const cargo = ["cargo", "test", "--offline", "--locked", "--release", "--manifest-path",
    `${authoring}/Cargo.toml`, "--features", "motion", "--test", "shaped_ride"];
const mutate = Bun.env.KEX_V5_MOTION_MUTATION === "1";

function run(cwd: string, args: string[], timeout: number) {
    const result = Bun.spawnSync([...cargo, ...args], {
        cwd, timeout,
        ...(mutate ? { env: { ...process.env, CARGO_TARGET_DIR: join(cwd, "target") } } : {}),
    });
    return { code: result.exitCode, out: result.stdout.toString() + result.stderr.toString() };
}

if (mutate) test("native v5: omitting the rail offset changes the edited march", () => {
    const scratch = mkdtempSync(join(tmpdir(), "kex-v5-motion-"));
    try {
        for (const dir of [authoring, kernel]) {
            cpSync(join(root, dir), join(scratch, dir), { recursive: true,
                filter: path => path !== join(root, dir, "target") });
        }
        mkdirSync(join(scratch, "oracle/rust-core"), { recursive: true });
        cpSync(join(root, fixture), join(scratch, fixture));
        const path = join(scratch, authoring, "src/shaped_ride.rs");
        const source = readFileSync(path, "utf8");
        const needle = "heart_to_rail: constants.heart_to_rail,";
        expect(source.split(needle)).toHaveLength(2);
        writeFileSync(path, source.replace(needle, "heart_to_rail: None,"));
        const result = run(scratch, ["edited", "--", "--exact"], 9_000);
        expect(result.code, result.out).toBe(101);
        expect(result.out).toContain("edited trajectory row 0 acceleration");
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}, 10_000);
else {
    test("native v5: saved documents reach sampled regions and motion", () => {
        const result = run(root, [], 55_000);
        expect(result.code, result.out).toBe(0);
    }, 60_000);

    test("standalone WASM links the v5 pipeline without oracle features or imports", () => {
        const result = run(root, ["--target", "wasm32-unknown-unknown", "--no-run", "--message-format=json"], 55_000);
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
