import { test } from "bun:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { word } from "./motion-source-cases";
import { buildNative, compareInputs, kernel, refs, runNative } from "./motion-source-native";

test("rounding retained inputs reports the first changed component, not the packed prefix", () => {
    const scratch = mkdtempSync(join(tmpdir(), "kexedit-motion-rounding-"));
    try {
        cpSync(kernel, scratch, { recursive: true, filter: path => path !== join(kernel, "target") });
        const path = join(scratch, "publication.rs");
        const source = readFileSync(path, "utf8");
        const needle = "inputs.push(input);";
        assert.equal(source.split(needle).length, 2, "expected exactly one accepted-input write");
        writeFileSync(path, source.replace(needle, `inputs.push(Input {
            omega: input.omega.map(|v| v as f32 as f64), a: input.a as f32 as f64,
        });`));
        const actual = runNative(buildNative(scratch), "precision");
        const expected = refs.get("precision")!;
        assert.deepEqual(actual.slice(0, 3), expected.slice(0, 3), "mutation must not affect policy publication");
        assert.throws(() => compareInputs("precision", actual.slice(3), expected.slice(3)),
            { message: `native precision: input[0].omega[0]: expected ${word(0.1)}, got ${word(Math.fround(0.1))}` });
    } finally {
        rmSync(scratch, { recursive: true, force: true });
    }
}, 5_000);
