import { resolve } from "node:path";
import { TICK_FLOATS } from "../../src/trajectory/trajectory";
import { check } from "./compare";
import { loadTransfers, targets } from "./policy-targets";

type Word = number | string;
type Prefix = {
    header: { endReason: string; endTick: number; count: number; rate: number; constants: { g: number } };
    ticks: number[];
};
export type ResultRow = number[] | string;
export const mutant = process.env.KEXEDIT_OBSERVATION_MUTANT;
export const observationTargets = mutant ? ["wasm"] as const : targets;
const source = resolve(mutant ?? `${import.meta.dir}/../../src/trajectory/kernel`);
const producers = new Map<typeof targets[number], ReturnType<typeof loadTransfers<"observationQuery">>>();

export async function queryRelease(target: typeof targets[number], id: string, pin: Prefix,
    queries: Word[][], displaced: boolean): Promise<ResultRow[]> {
    let producer = producers.get(target);
    if (!producer) {
        producer = loadTransfers(target, source, "kexedit_trajectory_kernel", ["observationQuery"],
            ["--offline", "--features", "policy-test"], `${source}/target/policy-oracle`);
        producers.set(target, producer);
    }
    const { observationQuery } = await producer;
    const { header: { count, endReason, endTick, rate, constants: { g } }, ticks } = pin;
    const reason = ["complete", "stalled", "unsatisfiable"].indexOf(endReason);
    check(id, "packed word count", ticks.length, count * TICK_FLOATS);
    const header = [count, reason, g, rate, Number(displaced)];
    const queryStart = header.length + ticks.length / 2;
    const input = new Float64Array(queryStart + 2 * queries.length);
    input.set(header);
    new Float32Array(input.buffer, header.length * 8, ticks.length).set(ticks);
    input.set(queries.flat().map(Number), queryStart);
    const output = new Float64Array(3 + 7 * queries.length + (displaced ? 0 : 16)).fill(NaN);
    const message = new Uint8Array(128 * queries.length);
    check(id, "output words", observationQuery(input, queries.length, output, message), output.length);
    check(id, "source verdict and prefix after queries", Array.from(output.subarray(0, 3)), [count, reason, endTick]);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const rows: ResultRow[] = queries.map(([tick, offset], i) => {
        const start = 3 + i * 7;
        const tag = output[start];
        if (tag === 0) return "null";
        if (tag === 1) return Array.from(output.subarray(start + 1, start + 7));
        if (!Number.isInteger(tag) || tag >= 0 || tag < -128)
            throw new Error(`${id} tick ${tick} offset ${offset}: invalid query tag ${tag}`);
        return `error: ${decoder.decode(message.subarray(i * 128, i * 128 - tag))}`;
    });
    for (let i = 3 + 7 * queries.length; i < output.length; i += 4)
        rows.push(Array.from(output.subarray(i, i + 4)));
    return rows;
}

export function queryExample(binary: string, id: string, words: Word[]): ResultRow[] {
    const native = Bun.spawnSync([binary], { stdin: Buffer.from(words.join(" ")), stderr: "inherit" });
    check(id, "exit", native.exitCode, 0);
    return native.stdout.toString().trim().split("\n").map(line =>
        line === "null" || line.startsWith("error: ") ? line : line.split(" ").map(Number));
}
