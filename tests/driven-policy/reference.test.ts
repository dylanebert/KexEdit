import { test } from "bun:test";
import { run } from "../../src/trajectory/policies";
import { check, diagnostic } from "../../oracle/rust-core/compare";
import { cases, constants, rate, verify } from "./cases";

import { forceCases } from "./forces";
import { freeCases, verifyFree } from "./free";

for (const fixture of [...cases, ...forceCases]) test(`reference: ${fixture.id}`, () => {
    const runCase = () => run(fixture.initial, fixture.intents, rate, fixture.constants ?? constants);
    const id = `reference ${fixture.id}`;
    if (!fixture.states) {
        verify(id, fixture, { inputs: [], states: [fixture.initial], diagnostic: diagnostic(runCase) });
        return;
    }
    const { history, refusal, trajectory } = runCase();
    check(id, "header.endTick", trajectory.header.endTick, fixture.states.length - 1);
    check(id, "header.count", trajectory.header.count, fixture.states.length);
    check(id, "header.endReason", trajectory.header.endReason, fixture.refusal?.reason ?? "complete");
    // The motion oracle retains raw refusal values; the pinned solve command
    // rejects nonfinite payloads (also exercised by oracle/rust-core/documents.test.ts).
    const error = refusal?.lane === "forces" && !Number.isFinite(refusal.have)
        ? `${refusal.quantity}: nonfinite refusal values (need ${refusal.need}, have ${refusal.have})` : undefined;
    verify(id, fixture, { ...history, refusal, diagnostic: error });
});

for (const fixture of freeCases) test(`reference: ${fixture.id}`, () => {
    const id = `reference ${fixture.id}`;
    const { history, refusal, trajectory } = run(fixture.initial, fixture.intents, fixture.rate ?? rate, fixture.constants ?? constants);
    verifyFree(id, fixture, { ...history, refusal });
    check(id, "header.endTick", trajectory.header.endTick, history.inputs.length);
    check(id, "header.count", trajectory.header.count, history.states.length);
    check(id, "header.endReason", trajectory.header.endReason, refusal?.reason ?? "complete");
});
