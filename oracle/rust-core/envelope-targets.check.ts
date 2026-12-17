import { beforeAll, expect, test } from "bun:test";
import { check } from "./compare";
import { envelopeBytes, type Input } from "./file-envelope-input";

const crate = `${import.meta.dir}/envelope-target`;
const wasmTarget = "wasm32-unknown-unknown";
const utf8 = new TextDecoder("utf-8", { fatal: true });
type Target = "native" | "wasm";
type Run = (id: string, bytes: Uint8Array) => string;

async function load(target: Target): Promise<Run> {
    const wasm = target === "wasm";
    const build = Bun.spawnSync(["cargo", "build", "--locked", "--release", "--target-dir", "target",
        ...(wasm ? ["--lib", "--target", wasmTarget] : ["--bin", "kexedit-envelope-oracle"])],
    { cwd: crate, stdout: "inherit", stderr: "inherit" });
    check(target, "release envelope build exit code", build.exitCode, 0);
    if (!wasm) return (id, bytes) => {
        const result = Bun.spawnSync([`${crate}/target/release/kexedit-envelope-oracle`], { stdin: bytes });
        if (result.exitCode !== 0) throw new Error(`${id}: native decoder exited ${result.exitCode}: ${utf8.decode(result.stderr)}`);
        return utf8.decode(result.stdout);
    };
    const module = await Bun.file(`${crate}/target/${wasmTarget}/release/kexedit_envelope_oracle.wasm`).arrayBuffer();
    const { instance } = await WebAssembly.instantiate(module);
    const { memory, prepare_input, decode_envelope } = instance.exports as {
        memory: WebAssembly.Memory;
        prepare_input(len: number): number;
        decode_envelope(): bigint;
    };
    return (_id, bytes) => {
        const input = prepare_input(bytes.length) >>> 0;
        new Uint8Array(memory.buffer, input, bytes.length).set(bytes);
        const reply = BigInt.asUintN(64, decode_envelope());
        const output = Number(reply & 0xffffffffn), length = Number(reply >> 32n);
        // The Rust call can grow linear memory; get a fresh view.
        return utf8.decode(new Uint8Array(memory.buffer, output, length));
    };
}

type Wire = null | boolean | ["number", string] | ["string", number[]] |
    ["array", Wire[]] | ["object", [number[], Wire][]];
type Result = ["ok", number, number, Wire] | ["error", number[]];
const utf16 = (units: number[]) => String.fromCharCode(...units);
const bits = new DataView(new ArrayBuffer(8));
function field(wire: Wire): unknown {
    if (wire === null || typeof wire === "boolean") return wire;
    switch (wire[0]) {
        case "number":
            bits.setBigUint64(0, BigInt(`0x${wire[1]}`));
            return bits.getFloat64(0);
        case "string": return utf16(wire[1]);
        case "array": return wire[1].map(field);
        case "object": return Object.fromEntries(wire[1].map(([key, value]) => [utf16(key), field(value)]));
    }
}

function compare(id: string, output: string, expected: Result) {
    // Only the Rust reply is parsed here, not the authored document.
    const actual: Result = JSON.parse(output);
    check(id, "verdict", actual[0], expected[0]);
    if (actual[0] === "ok" && expected[0] === "ok") {
        check(id, "file revision", actual[1], expected[1]);
        check(id, "motion version", actual[2], expected[2]);
        check(id, "fields", field(actual[3]), field(expected[3]));
        // Also reject a reply whose encoding was normalized by the field view.
        check(id, "field encoding", actual[3], expected[3]);
    } else if (actual[0] === "error" && expected[0] === "error") {
        check(id, "diagnostic", utf16(actual[1]), utf16(expected[1]));
    }
}

async function rows<T>(file: string): Promise<T[]> {
    const text = await Bun.file(new URL(file, import.meta.url)).text();
    return text.trimEnd().split("\n").map(line => JSON.parse(line));
}
const cases = await rows<[string, Input]>("file-envelope-cases.jsonl");
const reference = await rows<[string, Result]>("file-envelope-reference.jsonl");
check("release envelope", "pinned case names", cases.map(([name]) => name), reference.map(([name]) => name));
const pin = new Map(reference);

for (const target of ["native", "wasm"] as const) {
    let run: Run;
    beforeAll(async () => { run = await load(target); }, 60_000);

    test(`${target}: sign perturbation`, async () => {
        const name = "signed zero field", id = `${target} ${name}`;
        const input = cases.find(([key]) => key === name)![1];
        if (typeof input !== "string") throw new Error(`${id}: expected inline JSON text`);
        const expected = pin.get(name)!;
        compare(id, run(id, await envelopeBytes(input)), expected);
        const changed = run(id, await envelopeBytes(input.replace("-0", "0")));
        expect(() => compare(id, changed, expected)).toThrow(`${id} fields.sample: expected -0, got 0`);
    });

    for (const [name, input] of cases) test(`${target}: ${name}`, async () => {
        const id = `${target} ${name}`;
        compare(id, run(id, await envelopeBytes(input)), pin.get(name)!);
    });
}
