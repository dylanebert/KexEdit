import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { RideSource } from "../../src/trajectory/ride";
import { constants, sources, word } from "./motion-source-cases";

export const kernel = resolve(import.meta.dir, "../../src/trajectory/kernel");
export const refs = new Map<string, string[]>((await Bun.file(`${import.meta.dir}/motion-source-reference.jsonl`).text())
    .trim().split("\n").map(line => { const { id, lines } = JSON.parse(line); return [id, lines]; }));

export function buildNative(cwd: string) {
    const target = resolve(cwd, "target/motion-source-check");
    const build = Bun.spawnSync(["cargo", "build", "--offline", "--locked", "--features", "motion", "--example", "motion_source", "--target-dir", target], { cwd });
    assert.equal(build.exitCode, 0, build.stderr.toString());
    return resolve(target, "debug/examples/motion_source");
}

export function runNative(binary: string, id: string, s: RideSource = sources[id], edits?: readonly string[]) {
    const { position, rotation, speed, distance } = s.initial;
    const source = [
        [word(s.length), word(s.rate), ...constants(s.constants), ...[...position, ...rotation, speed, distance].map(word),
            ...(edits ? [s.spacing === undefined ? "default" : word(s.spacing)] : [])].join(" "),
        ...s.intents.map(({ shape, energy }) => [shape.kind, ...(shape.kind === "rates" ? shape.omega :
            shape.kind === "geometry" ? shape.radiansPerMeter : [shape.normal, shape.lateral, shape.roll]).map(word),
            energy.kind, ...(energy.kind === "driven" ? [energy.target, energy.accel].map(word) : [])].join(" ")),
        ...(edits ? ["edits", ...edits] : []),
    ].join("\n");
    const result = Bun.spawnSync([binary], { stdin: Buffer.from(source) });
    assert.equal(result.exitCode, 0, `native ${id}: ${result.stderr}`);
    return result.stdout.toString().trimEnd().split("\n");
}

export function compareInputs(id: string, actual: string[], expected: string[]) {
    assert.equal(actual.length, expected.length, `native ${id}: accepted input count`);
    const fields = ["omega[0]", "omega[1]", "omega[2]", "a"];
    for (const [tick, row] of expected.entries()) {
        const got = actual[tick].split(" ");
        const want = row.split(" ");
        assert.equal(got.length, fields.length, `native ${id}: input[${tick}] width`);
        for (const [i, field] of fields.entries()) {
            if (got[i] !== want[i]) {
                throw new Error(`native ${id}: input[${tick}].${field}: expected ${want[i]}, got ${got[i]}`);
            }
        }
    }
}
