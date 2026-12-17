import { beforeAll, expect, test } from "bun:test";
import { check, compare } from "./compare";
import { loadShaped, targets } from "./policy-targets";
import motion from "./shaped-motion-reference.json";
import { shapedCases } from "./shaped-region-cases";
import { compareShaped } from "./shaped-region-comparison";

const suffix = "refused-before-shaped-suffix";
const outcomes: Record<string, unknown> = motion;
check("shaped motion pin", "cases", Object.keys(outcomes).sort(), Object.keys(shapedCases).sort());

for (const target of targets) {
    let run: Awaited<ReturnType<typeof loadShaped>>;
    beforeAll(async () => { run = await loadShaped(target); }, 30_000);

    test(`${target}: interior perturbation after refusal`, () => {
        const id = `${target} ${suffix}`;
        const doc = shapedCases[suffix];
        const base = run(id, doc);
        compareShaped(target, suffix, base.rows);
        check(id, "refusal.tick", base.trace?.refusal?.tick, 1);
        const changed = run(id, { ...doc, transitions: doc.transitions.map(span => ({
            ...span, shape: { id: "linear", params: null },
        })) });
        check(id, "unchanged trace", changed.trace, base.trace);
        check(id, "changed intent in suffix", changed.rows.find(row => row.startsWith("intent 3 ")),
            "intent 3 forces 3 0 0 driven 4.75 25");
        expect(() => compareShaped(target, suffix, changed.rows))
            .toThrow(`${id} pitch tick 3 sample: expected 'sample pitch 3 2', got 'sample pitch 3 3'`);
    });

    for (const [name, doc] of Object.entries(shapedCases)) test(`${target}: ${name}`, () => {
        const id = `${target} ${name}`;
        const { rows, trace } = run(id, doc);
        compareShaped(target, name, rows);
        if (!trace) {
            check(id, "motion outcome", { error: rows[0].slice("error ".length) }, outcomes[name]);
            return;
        }
        check(id, "motion diagnostic", trace.diagnostic, undefined);
        check(id, "motion outcome", { verdict: trace.verdict, accepted: trace.inputs.length,
            ...(trace.refusal && { refusal: trace.refusal }) }, outcomes[name]);
        check(id, "state count", trace.states.length, trace.inputs.length + 1);
        check(id, "initial state", trace.states[0], { ...doc.initial, distance: 0 });
        if (name === "one-tick-center") {
            // At level entry h=0, the excess 2g of normal load is v * pitch.
            const { a, omega: [pitch, yaw, roll] } = trace.inputs[0];
            compare(id, "tick 0 pitch rate", pitch, { kind: "scalar", value: 2 * 9.81 / 6.7, bound: 2 ** -44 });
            check(id, "tick 0 yaw, roll, acceleration", [yaw, roll, a], [0, 2, 3]);
        }
        if (name === suffix) {
            // One straight tick accepts −25 m/s² before the speed-floor refusal.
            check(id, "accepted input", trace.inputs[0], { omega: [0, 0, 0], a: -25 });
            const state = trace.states[1];
            check(id, "accepted frame and speed", [state.rotation, state.speed], [[0, 0, 0, 1], 4.75]);
            const distance = (5 + 4.75) / 200;
            for (const [field, value, expected] of [["x", state.position[0], 0], ["y", state.position[1], 0],
                ["z", state.position[2], -distance], ["distance", state.distance, distance]] as const) {
                compare(id, `accepted ${field}`, value, { kind: "scalar", value: expected, bound: 2 ** -53 });
            }
        }
    });
}
