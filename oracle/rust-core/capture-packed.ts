// Run in the reference worktree, with packed-cases.ts alongside this file.
import assert from "node:assert/strict";
import { writeTick } from "../../src/trajectory/integrator";
import { run } from "../../src/trajectory/policies";
import { bits, cases, compareRows, headerWords, word } from "./packed-cases";

for (const c of cases) {
    const result = (() => {
        try {
            return run(c.initial, c.intents, c.rate, c.constants);
        } catch (error) {
            if (!(error instanceof Error) || !["empty-intents", "float32-overflow", "overflow-on-refusal"].includes(c.id)) throw error;
            console.log(JSON.stringify({ id: c.id, error: error.message }));
        }
    })();
    if (!result) continue;
    const { trajectory, history } = result;
    const rows = bits(trajectory.ticks);
    if (c.id === "changing") {
        // Keep every state intact; attach the following input to interior rows.
        const shifted = trajectory.ticks.slice();
        for (let i = 1; i < history.inputs.length; i++) writeTick(shifted, i, history.states[i], history.inputs[i]);
        assert.throws(() => compareRows(c.id, bits(shifted), rows), /changing: tick 1 lane omega/);
    }
    console.log(JSON.stringify({ id: c.id, header: headerWords(trajectory.header).map(word), rows }));
}
