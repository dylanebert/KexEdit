import { test } from "bun:test";
import assert from "node:assert/strict";
import { withMutation } from "./motion-mutation";
import { word } from "./motion-source-cases";
import { buildNative, compareInputs, refs, runNative } from "./motion-target";

test("rounding retained inputs reports the first changed component, not the packed prefix", () =>
    withMutation("publication.rs", "inputs.push(input);", `inputs.push(Input {
        omega: input.omega.map(|v| v as f32 as f64), a: input.a as f32 as f64,
    });`, scratch => {
        const actual = runNative(buildNative(scratch), "precision");
        const expected = refs.get("precision")!;
        assert.deepEqual(actual.slice(0, 3), expected.slice(0, 3), "mutation must not affect policy publication");
        assert.throws(() => compareInputs("native precision", actual.slice(3), expected.slice(3)),
            { message: `native precision: input[0].omega[0]: expected ${word(0.1)}, got ${word(Math.fround(0.1))}` });
    }), 5_000);
