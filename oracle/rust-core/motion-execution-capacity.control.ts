import { test } from "bun:test";
import assert from "node:assert/strict";
import { compareExecution } from "./motion-execution-target";
import { withMutation } from "./motion-mutation";
import { buildNative, runNative } from "./motion-target";

test("sizing by solved prefix refuses an append that fits authored capacity", () =>
    withMutation("motion.rs", "capacities(prefix.length, travel, spacing)",
        "capacities(trajectory.inputs.len(), travel, spacing)", scratch => {
            const binary = buildNative(scratch);
            assert.throws(() => compareExecution((id, source, edits) => runNative(binary, id, source, edits), "native", "authored-capacity"),
                /expected pass 2 0 0 1, got edit error ride capacity: 2049 ticks exceed 1024$/);
        }), 5_000);
