import { test } from "bun:test";
import assert from "node:assert/strict";
import { compareExecution } from "./motion-execution-target";
import { withMutation } from "./motion-mutation";
import { buildWasm } from "./motion-target";

test("a changed execution word identifies the target, stream and first bad tick", () =>
    withMutation("execution.rs", "self.ticks\n                    .push(Row::pack(state, self.inputs[tick.saturating_sub(1)]));",
        // Neither integration nor path publication reads the reserved lane.
        `let mut row = Row::pack(state, self.inputs[tick.saturating_sub(1)]);
        if tick == 1 { row.reserved[0] = 1.0; }
        self.ticks.push(row);`, async scratch => {
            const run = await buildWasm(scratch);
            assert.throws(() => compareExecution(run, "wasm", "precision"), {
                message: "wasm precision: execution stream: tick 1 float 14: expected 0000000000000000, got 3ff0000000000000",
            });
        }), 10_000);
