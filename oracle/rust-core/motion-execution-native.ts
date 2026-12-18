import assert from "node:assert/strict";
import { cases, digest } from "./motion-execution-cases";
import { word } from "./motion-source-cases";
import { compareInputs, refs, runNative } from "./motion-source-native";

export const pins = new Map<string, string[]>((await Bun.file(`${import.meta.dir}/motion-execution-reference.jsonl`).text())
    .trim().split("\n").map(line => { const { id, lines } = JSON.parse(line); return [id, lines]; }));

export function compareExecution(binary: string, id: string) {
    const { source, edits = [] } = cases[id];
    const lines = runNative(binary, id, source,
        edits.map(({ from, count, input }) => [from, count, ...[...input.omega, input.a].map(word)].join(" ")));
    const expected = pins.get(id)!;
    if (expected[0].startsWith("ticks ")) {
        const inputLine = lines.shift()!;
        assert.match(inputLine, /^inputs(?: \S+ \S+ \S+ \S+)+$/, `native ${id}: resolved execution inputs`);
        if (id === "precision" || id === "partial-force-refusal") {
            compareInputs(id, inputLine.slice(7).match(/\S+ \S+ \S+ \S+/g)!, refs.get(id)!.slice(3));
        }
    }
    for (const [i, line] of lines.entries()) {
        const stream = /^(ticks \S+ \S+ \S+ |path \S+ \S+ \S+ \S+ \S+ )(.+)$/.exec(line);
        const actual = stream ? stream[1] + digest(stream[2]) : line;
        if (actual !== expected[i]) throw new Error(`native ${id}, line ${i + 1}: expected ${expected[i]}, got ${actual}`);
    }
    assert.equal(lines.length, expected.length, `native ${id}: output length`);
}
