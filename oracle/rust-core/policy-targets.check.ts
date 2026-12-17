import { beforeAll, expect, test } from "bun:test";
import { cases, constants, rate, verify } from "../../tests/driven-policy/cases";
import { forceCases } from "../../tests/driven-policy/forces";
import { freeCases, verifyFree } from "../../tests/driven-policy/free";
import pinned from "../../tests/driven-policy/free-prefix.json";
import { check } from "./compare";
import { loadPolicy, targets, type PolicyTrace } from "./policy-targets";

const ramp = cases[0];
function verifyCase(id: string, fixture: (typeof cases)[number], trace: PolicyTrace) {
    check(id, "verdict", trace.verdict, fixture.states ? fixture.refusal?.reason ?? "complete" : "evaluation-error");
    verify(id, fixture, trace);
}

for (const target of targets) {
    // Loading is mandatory for this suite: no default adapter, and no
    // substituting reference output if a target fails to build or load.
    let run: Awaited<ReturnType<typeof loadPolicy>>;
    beforeAll(async () => { run = await loadPolicy(target); }, 30_000);
    test(`${target}: accepted-input perturbation preserves verdict but identifies tick and field`, () => {
        const id = `${target} ${ramp.id}`;
        const trace = run(id, ramp.initial, ramp.intents, rate, constants);
        verifyCase(id, ramp, trace);
        const inputs = trace.inputs.map((row, tick) => tick === 2 ? { ...row, a: 0.5 } : row);
        expect(() => verifyCase(id, ramp, { ...trace, inputs })).toThrow(`${id} input[2].a: expected 0.25, got 0.5`);
    });
    for (const fixture of [...cases, ...forceCases]) test(`${target}: ${fixture.id}`, () => {
        const id = `${target} ${fixture.id}`;
        verifyCase(id, fixture, run(id, fixture.initial, fixture.intents, rate, fixture.constants ?? constants));
    });
    for (const fixture of freeCases) test(`${target}: ${fixture.id}`, () => {
        const id = `${target} ${fixture.id}`;
        const trace = run(id, fixture.initial, fixture.intents, fixture.rate ?? rate, fixture.constants ?? constants);
        const expected = pinned[fixture.id as keyof typeof pinned];
        check(id, "verdict", trace.verdict, ("refusal" in expected ? expected.refusal?.reason : undefined) ?? "complete");
        verifyFree(id, fixture, trace);
    });
}
