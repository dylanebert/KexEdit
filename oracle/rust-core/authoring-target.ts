import { check } from "./compare";

const crate = `${import.meta.dir}/envelope-target`;
const wasmTarget = "wasm32-unknown-unknown";
export const utf8 = new TextDecoder("utf-8", { fatal: true });
export const targets = ["native", "wasm"] as const;
export type Run = (id: string, bytes: Uint8Array) => Uint8Array;

export async function load(target: typeof targets[number], operation: "decode_envelope" | "roundtrip_v5" | "roundtrip_v6"): Promise<Run> {
    const wasm = target === "wasm";
    const build = Bun.spawnSync(["cargo", "build", "--locked", "--release", "--target-dir", "target",
        ...(wasm ? ["--lib", "--target", wasmTarget] : ["--bin", "kexedit-envelope-oracle"])],
    { cwd: crate, stdout: "inherit", stderr: "inherit" });
    check(target, "release authoring build exit code", build.exitCode, 0);
    if (!wasm) return (id, bytes) => {
        const result = Bun.spawnSync([`${crate}/target/release/kexedit-envelope-oracle`,
            ...(operation === "decode_envelope" ? [] : [operation])], { stdin: bytes });
        if (result.exitCode !== 0) throw new Error(`${id}: native oracle exited ${result.exitCode}: ${utf8.decode(result.stderr)}`);
        return result.stdout;
    };
    const module = await Bun.file(`${crate}/target/${wasmTarget}/release/kexedit_envelope_oracle.wasm`).arrayBuffer();
    const { instance } = await WebAssembly.instantiate(module);
    const { memory, prepare_input, [operation]: run } = instance.exports as {
        memory: WebAssembly.Memory;
        prepare_input(len: number): number;
    } & Record<typeof operation, () => bigint>;
    return (id, bytes) => {
        try {
            const input = prepare_input(bytes.length) >>> 0;
            new Uint8Array(memory.buffer, input, bytes.length).set(bytes);
            const reply = BigInt.asUintN(64, run());
            const output = Number(reply & 0xffffffffn), length = Number(reply >> 32n);
            // The call may grow memory, and the next call reuses the buffer.
            return new Uint8Array(memory.buffer, output, length).slice();
        } catch (cause) {
            throw new Error(`${id}: WASM oracle execution failed`, { cause });
        }
    };
}

export async function rows<T>(file: string): Promise<T[]> {
    const text = await Bun.file(new URL(file, import.meta.url)).text();
    return text.trimEnd().split("\n").map(line => JSON.parse(line));
}
