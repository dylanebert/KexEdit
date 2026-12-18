import { beforeAll, test } from "bun:test";
import assert from "node:assert/strict";
import { KERNEL_WASM_BASE64 } from "../../src/trajectory/kernel.wasm";
import { sources } from "./motion-source-cases";
import { buildNative, compareInputs, kernel, refs, runNative } from "./motion-source-native";

let binary: string;
beforeAll(() => {
    assert.deepEqual([...refs.keys()], Object.keys(sources), "motion source fixture coverage");
    binary = buildNative(kernel);
}, 30_000);

for (const id of Object.keys(sources)) test(`native motion source: ${id}`, () => {
    const expected = refs.get(id)!;
    const actual = runNative(binary, id);
    if (expected.length === 1) {
        assert.deepEqual(actual, expected, `native ${id}: evaluation diagnostic`);
        return;
    }
    assert.equal(actual[0], expected[0], `native ${id}: authored length and header`);
    assert.equal(actual[1], expected[1], `native ${id}: refusal`);
    assert.equal(actual[2], expected[2], `native ${id}: packed policy prefix`);
    compareInputs(id, actual.slice(3), expected.slice(3));
});

test("standalone WASM caller links without policy-test transports", () => {
    const result = Bun.spawnSync(["cargo", "build", "--offline", "--locked", "--target", "wasm32-unknown-unknown",
        "--features", "motion", "--example", "motion_source", "--target-dir", "target/motion-source-check"], { cwd: kernel });
    assert.equal(result.exitCode, 0, result.stderr.toString());
    const binary = Bun.file(`${kernel}/target/motion-source-check/wasm32-unknown-unknown/debug/examples/motion_source.wasm`);
    return binary.arrayBuffer().then(bytes => {
        const module = new WebAssembly.Module(bytes);
        assert.deepEqual(WebAssembly.Module.imports(module), [], "standalone WASM must not import browser memory or host code");
        const functions = WebAssembly.Module.exports(module).filter(entry => entry.kind === "function");
        assert.deepEqual(functions.map(entry => entry.name), ["main"], "standalone WASM function exports");
    });
}, 30_000);

test("the shipped shared-memory module matches both the pin and the release build", () => {
    const sha = new Bun.CryptoHasher("sha256").update(Buffer.from(KERNEL_WASM_BASE64, "base64")).digest("hex");
    assert.equal(sha, "a5518b3221278e433773188da9a9d30b5edd7b49c7fe819328e290bb6cc1ec93");
    const build = Bun.spawnSync(["bun", "build.ts", "--check"], { cwd: kernel });
    assert.equal(build.exitCode, 0, `${build.stdout}${build.stderr}`);
}, 30_000);
