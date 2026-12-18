import assert from "node:assert/strict";
import { captureExecution } from "./capture-motion-execution";
import { cases, digest } from "./motion-execution-cases";
import { sources, word } from "./motion-source-cases";
import { compareInputs, refs, type Target } from "./motion-target";

export const pins = new Map<string, string[]>((await Bun.file(`${import.meta.dir}/motion-execution-reference.jsonl`).text())
    .trim().split("\n").map(line => { const { id, lines } = JSON.parse(line); return [id, lines]; }));

export const corpus = { ...Object.fromEntries(Object.entries(sources).map(([id, source]) => [id, { source }])), ...cases };

export function compareWords(label: string, actual: string, expected: string, width: number, row: string) {
    const got = actual.split(" ");
    const want = expected.split(" ");
    const first = want.findIndex((word, i) => word !== got[i]);
    if (first !== -1) {
        throw new Error(`${label}: ${row} ${Math.floor(first / width)} float ${first % width}: expected ${want[first]}, got ${got[first]}`);
    }
    assert.equal(got.length, want.length, `${label}: packed word count`);
}

const packed = /^(ticks \S+ \S+ \S+ |path \S+ \S+ \S+ \S+ \S+ )(.+)$/;

export function compareExecution(run: Target, target: string, id: string) {
    const label = `${target} ${id}`;
    const { source, edits = [] } = corpus[id];
    const lines = run(id, source, edits.map(({ from, count, input }) => [from, count, ...[...input.omega, input.a].map(word)].join(" ")));
    const policy = refs.get(id);
    const executionPin = pins.get(id === "rail-constant" ? "stationary" : id);
    const diagnostic = [executionPin, policy].find(pin => pin?.[0].startsWith("error "));
    if (diagnostic) {
        assert.deepEqual(lines, diagnostic, `${label}: evaluation diagnostic`);
        return;
    }
    assert.ok(policy, `${label}: missing policy pin`);
    assert.ok(executionPin || (policy[1] !== "none" && policy[0].split(" ")[4] === "0"), `${label}: missing execution pin`);
    const expected = executionPin ?? ["none"];
    const separator = lines.indexOf("execution");
    assert.ok(separator >= 3, `${label}: expected successful evaluation with policy and execution sections, got ${lines[0]}`);
    assert.equal(lines[0], policy[0], `${label}: policy authored length and header`);
    assert.equal(lines[1], policy[1], `${label}: refusal`);
    compareWords(`${label}: policy stream`, lines[2], policy[2], 16, "tick");
    compareInputs(`${label}: policy`, lines.slice(3, separator), policy.slice(3));

    const execution = lines.slice(separator + 1);
    if (expected[0].startsWith("ticks ")) {
        const inputs = execution.shift() ?? "";
        assert.match(inputs, /^inputs(?: \S+ \S+ \S+ \S+)+$/, `${label}: missing execution handle or accepted inputs`);
        compareInputs(`${label}: execution`, inputs.slice(7).match(/\S+ \S+ \S+ \S+/g)!, policy.slice(3));
    }
    for (const [i, line] of execution.entries()) {
        const stream = packed.exec(line);
        const actual = stream ? stream[1] + digest(stream[2]) : line;
        if (actual === expected[i]) continue;
        if (stream && expected[i]?.startsWith(stream[1]) && (source.spacing ?? 0.5) > 0) {
            // Reopen packed words only on failure. Use the browser output to
            // localize the error only if it still matches the stored digest.
            // This branch requires a published reference stream (never a
            // negative-count fixture or any other diagnostic fixture).
            const raw = packed.exec(captureExecution(source, edits, text => text)[i]);
            if (raw && raw[1] + digest(raw[2]) === expected[i]) {
                const ticks = stream[1].startsWith("ticks ");
                compareWords(`${label}: ${ticks ? "execution stream" : "path stream"}`, stream[2], raw[2],
                    ticks ? 16 : 8, ticks ? "tick" : "pose");
            }
        }
        throw new Error(`${label}, line ${i + 1}: expected ${expected[i]}, got ${actual}`);
    }
    assert.equal(execution.length, expected.length, `${label}: execution output length`);
}
