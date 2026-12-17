import { dlopen, suffix } from "bun:ffi";
import { resolve } from "node:path";
import type { State } from "../../src/trajectory/integrator";
import type { Intent, Refusal } from "../../src/trajectory/policies";
import type { RideConstants } from "../../src/trajectory/trajectory";
import type { Trace } from "../../tests/driven-policy/cases";
import { check } from "./compare";

export const targets = ["native", "wasm"] as const;
type Target = typeof targets[number];
type Transfer = (source: Float64Array, count: number, output: Float64Array, message: Uint8Array) => number;
export type PolicyTrace = Trace & { verdict: "complete" | "stalled" | "unsatisfiable" | "evaluation-error" };
const kernel = resolve(import.meta.dir, "../../src/trajectory/kernel");
const targetDir = resolve(kernel, "target/policy-oracle");

export async function loadPolicy(target: Target) {
    const wasm = target === "wasm";
    const result = Bun.spawnSync(["cargo", "rustc", "--locked", "--release", "--lib", "--features", "policy-test",
        "--target-dir", targetDir, "--crate-type", "cdylib",
        ...(wasm ? ["--target", "wasm32-unknown-unknown", "--", "-C", "link-arg=--export=__heap_base"] : [])],
    { cwd: kernel, stdout: "inherit", stderr: "inherit" });
    check(target, "release policy build exit code", result.exitCode, 0);
    const root = wasm ? `${targetDir}/wasm32-unknown-unknown/release` : `${targetDir}/release`;
    let transfer: Transfer;
    if (wasm) {
        const bytes = await Bun.file(`${root}/kexedit_trajectory_kernel.wasm`).arrayBuffer();
        const { instance } = await WebAssembly.instantiate(bytes);
        const { memory, __heap_base, policyTrace } = instance.exports as {
            memory: WebAssembly.Memory; __heap_base: WebAssembly.Global<number>;
            policyTrace(source: number, count: number, output: number, message: number): number;
        };
        transfer = (source, count, output, message) => {
            const start = Math.ceil(__heap_base.value / 8) * 8;
            const rows = start + source.byteLength, text = rows + output.byteLength;
            const pages = Math.ceil((text + message.byteLength - memory.buffer.byteLength) / 65536);
            if (pages > 0) memory.grow(pages);
            new Float64Array(memory.buffer, start, source.length).set(source);
            new Uint8Array(memory.buffer, rows, output.byteLength + message.byteLength).fill(0);
            const len = policyTrace(start, count, rows, text);
            output.set(new Float64Array(memory.buffer, rows, output.length));
            message.set(new Uint8Array(memory.buffer, text, message.length));
            return len;
        };
    } else {
        const prefix = process.platform === "win32" ? "" : "lib";
        const { symbols } = dlopen(`${root}/${prefix}kexedit_trajectory_kernel.${suffix}`, {
            policyTrace: { args: ["ptr", "u32", "ptr", "ptr"], returns: "u32" },
        });
        transfer = symbols.policyTrace;
    }
    return (id: string, initial: State, intents: readonly Intent[], rate: number, c: RideConstants): PolicyTrace => {
        const source = Float64Array.from([rate, c.g, c.heartToCom, c.heartToRail ?? 0, c.friction, c.drag, c.mass,
            ...initial.position, ...initial.rotation, initial.speed, initial.distance, ...intents.flatMap(({ shape, energy }) => {
                const vector = shape.kind === "rates" ? [0, ...shape.omega] : shape.kind === "geometry"
                    ? [1, ...shape.radiansPerMeter] : [2, shape.normal, shape.lateral, shape.roll];
                return [...vector, ...(energy.kind === "free" ? [0, 0, 0] : [1, energy.target, energy.accel])];
            })]);
        const output = new Float64Array(14 + intents.length * 13), message = new Uint8Array(256);
        const length = transfer(source, intents.length, output, message);
        const [count, stop, tick, need, have] = output;
        if (!Number.isInteger(count) || count < 0 || count > intents.length) throw new Error(`${id} invalid accepted count ${count}`);
        if (length > message.length) throw new Error(`${id} invalid diagnostic length ${length}`);
        const diagnostic = length ? new TextDecoder("utf-8", { fatal: true }).decode(message.subarray(0, length)) : undefined;
        const state = (i: number): State => ({ position: [output[i], output[i + 1], output[i + 2]],
            rotation: [output[i + 3], output[i + 4], output[i + 5], output[i + 6]], speed: output[i + 7], distance: output[i + 8] });
        const states = [state(5)], inputs = [];
        for (let i = 14; i < 14 + count * 13; i += 13) {
            inputs.push({ omega: [output[i], output[i + 1], output[i + 2]] as const, a: output[i + 3] });
            states.push(state(i + 4));
        }
        const base = { states, inputs, diagnostic };
        if (stop === 0) return { ...base, verdict: "complete" };
        if (stop === 5) return { ...base, verdict: "evaluation-error" };
        if (stop === 1) return { ...base, verdict: "stalled", refusal: { lane: "energy", reason: "stalled", tick, need, have } };
        const quantity = (["speed magnitude", "normal discriminant", "lateral denominator × speed"] as const)[stop - 2];
        if (!quantity) throw new Error(`${id} unknown stop tag ${stop}`);
        const refusal: Refusal = { lane: "forces", quantity, reason: "unsatisfiable", tick, need, have };
        return { ...base, refusal, verdict: "unsatisfiable" };
    };
}
