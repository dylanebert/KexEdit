import assert from "node:assert/strict";
import { resolve } from "node:path";
import type { RideSource } from "../../src/trajectory/ride";
import { constants, sources, word } from "./motion-source-cases";

export const kernel = resolve(import.meta.dir, "../../src/trajectory/kernel");
export const refs = new Map<string, string[]>((await Bun.file(`${import.meta.dir}/motion-source-reference.jsonl`).text())
    .trim().split("\n").map(line => { const { id, lines } = JSON.parse(line); return [id, lines]; }));

export type Target = (id: string, source: RideSource, edits?: readonly string[]) => string[];

function build(cwd: string, wasm: boolean, release: boolean) {
    const target = resolve(cwd, "target/motion-source-check");
    const triple = "wasm32-unknown-unknown";
    const build = Bun.spawnSync(["cargo", "build", "--offline", "--locked", "--features", "motion",
        "--example", "motion_source", "--target-dir", target, ...(release ? ["--release"] : []),
        ...(wasm ? ["--target", triple] : [])], { cwd });
    assert.equal(build.exitCode, 0, build.stderr.toString());
    return resolve(target, ...(wasm ? [triple] : []), release ? "release" : "debug", "examples", `motion_source${wasm ? ".wasm" : ""}`);
}

export const buildNative = (cwd: string, release = false) => build(cwd, false, release);

export async function buildWasm(cwd: string): Promise<Target> {
    const file = build(cwd, true, true);
    const module = new WebAssembly.Module(await Bun.file(file).arrayBuffer());
    assert.deepEqual(WebAssembly.Module.imports(module), [], "standalone WASM imports");
    assert.deepEqual(WebAssembly.Module.exports(module).filter(entry => entry.kind === "function").map(entry => entry.name).sort(),
        ["main", "motion_input", "motion_output", "motion_run"], "standalone WASM function exports");
    const { memory, motion_input, motion_run, motion_output } = new WebAssembly.Instance(module).exports as {
        memory: WebAssembly.Memory;
        motion_input(length: number): number;
        motion_run(): number;
        motion_output(): number;
    };
    return (id, s, edits) => {
        try {
            const bytes = Buffer.from(encode(s, edits));
            const input = motion_input(bytes.length);
            new Uint8Array(memory.buffer, input, bytes.length).set(bytes);
            const len = motion_run();
            return Buffer.from(memory.buffer, motion_output(), len).toString().trimEnd().split("\n");
        } catch (error) {
            throw new Error(`wasm ${id}: motion transport failed`, { cause: error });
        }
    };
}

function encode(s: RideSource, edits?: readonly string[]) {
    const { position, rotation, speed, distance } = s.initial;
    return [
        [word(s.length), word(s.rate), ...constants(s.constants), ...[...position, ...rotation, speed, distance].map(word),
            ...(edits ? [s.spacing === undefined ? "default" : word(s.spacing)] : [])].join(" "),
        ...s.intents.map(({ shape, energy }) => [shape.kind, ...(shape.kind === "rates" ? shape.omega :
            shape.kind === "geometry" ? shape.radiansPerMeter : [shape.normal, shape.lateral, shape.roll]).map(word),
            energy.kind, ...(energy.kind === "driven" ? [energy.target, energy.accel].map(word) : [])].join(" ")),
        ...(edits ? ["edits", ...edits] : []),
    ].join("\n");
}

export function runNative(binary: string, id: string, s: RideSource = sources[id], edits?: readonly string[]) {
    const result = Bun.spawnSync([binary], { stdin: Buffer.from(encode(s, edits)) });
    assert.equal(result.exitCode, 0, `native ${id}: ${result.stderr}`);
    return result.stdout.toString().trimEnd().split("\n");
}

export function compareInputs(id: string, actual: string[], expected: string[]) {
    assert.equal(actual.length, expected.length, `${id}: accepted input count`);
    const fields = ["omega[0]", "omega[1]", "omega[2]", "a"];
    for (const [tick, row] of expected.entries()) {
        const got = actual[tick].split(" ");
        const want = row.split(" ");
        assert.equal(got.length, fields.length, `${id}: input[${tick}] width`);
        for (const [i, field] of fields.entries()) {
            if (got[i] !== want[i]) {
                throw new Error(`${id}: input[${tick}].${field}: expected ${want[i]}, got ${got[i]}`);
            }
        }
    }
}
