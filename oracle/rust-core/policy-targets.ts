import { dlopen, suffix } from "bun:ffi";
import { resolve } from "node:path";
import type { State } from "../../src/trajectory/integrator";
import type { Intent, Refusal } from "../../src/trajectory/policies";
import { TICK_BYTES, TICK_LANES, type RideConstants } from "../../src/trajectory/trajectory";
import type { Trace } from "../../tests/driven-policy/cases";
import { check } from "./compare";
import type { PrescriptionLanes } from "../../src/authoring/prescriptions";
import type { LaneDocument } from "../../src/authoring/document";
import { canonicalRows, encodeFields } from "./shaped-region-transport";

export const targets = ["native", "wasm"] as const;
type Target = typeof targets[number];
type Transfer = (source: Float64Array, count: number, output: Float64Array, message: Uint8Array) => number;
export type PolicyTrace = Trace & { verdict: "complete" | "stalled" | "unsatisfiable" | "evaluation-error" };
const kernel = resolve(import.meta.dir, "../../src/trajectory/kernel");
const targetDir = resolve(kernel, "target/policy-oracle");

// Each clean suite asks Cargo for the same cdylib. Cargo checks freshness and
// separates native from WASM; mutation builds stay inside their copied source.
export function loadPolicyTransfers<T extends string>(target: Target, symbols: readonly T[],
    { mutant, offline }: { mutant?: string; offline?: boolean } = {}) {
    const source = mutant === undefined ? kernel : resolve(mutant);
    // Some mutation controls build both targets concurrently.
    const buildDir = mutant === undefined ? targetDir : resolve(source, `target/policy-oracle-${target}`);
    return loadTransfers(target, source, "kexedit_trajectory_kernel", symbols,
        ["--features", "policy-test", ...(offline ? ["--offline"] : [])], buildDir);
}

const loadTarget = (target: Target) => loadPolicyTransfers(target, ["policyTrace", "regionTrace", "shapedTrace"]);

export async function loadTransfers<T extends string>(target: Target, cwd: string, artifact: string,
    symbols: readonly T[], flags: string[] = [], buildDir = targetDir): Promise<Record<T, Transfer>> {
    const wasm = target === "wasm";
    const result = Bun.spawnSync(["cargo", "rustc", "--locked", "--release", "--lib", ...flags,
        "--target-dir", buildDir, "--crate-type", "cdylib",
        ...(wasm ? ["--target", "wasm32-unknown-unknown"] : [])],
    { cwd, stdout: "inherit", stderr: "inherit" });
    check(target, `release ${artifact} build exit code`, result.exitCode, 0);
    const root = wasm ? `${buildDir}/wasm32-unknown-unknown/release` : `${buildDir}/release`;
    if (wasm) {
        const bytes = await Bun.file(`${root}/${artifact}.wasm`).arrayBuffer();
        const { instance } = await WebAssembly.instantiate(bytes);
        type Call = (source: number, count: number, output: number, message: number) => number;
        const { memory, oracleAlloc, oracleFree } = instance.exports as {
            memory: WebAssembly.Memory;
            oracleAlloc(bytes: number): number;
            oracleFree(ptr: number, bytes: number): void;
        };
        const transfer = (call: Call): Transfer => (source, count, output, message) => {
            const bytes = source.byteLength + output.byteLength + message.byteLength;
            const start = oracleAlloc(bytes);
            if (!start) throw new Error(`${target} oracle buffer allocation failed`);
            const rows = start + source.byteLength, text = rows + output.byteLength;
            try {
                new Float64Array(memory.buffer, start, source.length).set(source);
                const outputBytes = new Uint8Array(output.buffer, output.byteOffset, output.byteLength);
                new Uint8Array(memory.buffer, rows, output.byteLength).set(outputBytes);
                const len = call(start, count, rows, text);
                // Rust can grow memory during the call. Read from the new buffer.
                outputBytes.set(new Uint8Array(memory.buffer, rows, output.byteLength));
                message.set(new Uint8Array(memory.buffer, text, message.length));
                return len;
            } finally {
                oracleFree(start, bytes);
            }
        };
        return Object.fromEntries(symbols.map(name => {
            const call = instance.exports[name];
            if (typeof call !== "function") throw new Error(`${target} ${artifact}: missing ${name}`);
            return [name, transfer(call as Call)];
        })) as Record<T, Transfer>;
    }
    const prefix = process.platform === "win32" ? "" : "lib";
    const signature = { args: ["ptr", "u32", "ptr", "ptr"], returns: "u32" } as const;
    return dlopen(`${root}/${prefix}${artifact}.${suffix}`,
        Object.fromEntries(symbols.map(name => [name, signature]))).symbols as Record<T, Transfer>;
}

function header(initial: State, rate: number, c: RideConstants) {
    return [rate, c.g, c.heartToCom, c.heartToRail ?? 0, c.friction, c.drag, c.mass,
        ...initial.position, ...initial.rotation, initial.speed, initial.distance];
}

export async function loadPolicy(target: Target) {
    const { policyTrace } = await loadTarget(target);
    return (id: string, initial: State, intents: readonly Intent[], rate: number, c: RideConstants): PolicyTrace => {
        const source = Float64Array.from([...header(initial, rate, c), ...intentWords(intents)]);
        const output = new Float64Array(14 + intents.length * 13), message = new Uint8Array(256);
        const length = policyTrace(source, intents.length, output, message);
        return decodeTrace(id, intents.length, output, decodeMessage(id, length, message));
    };
}

function intentWords(intents: readonly Intent[]) {
    return intents.flatMap(({ shape, energy }) => {
        const vector = shape.kind === "rates" ? [0, ...shape.omega] : shape.kind === "geometry"
            ? [1, ...shape.radiansPerMeter] : [2, shape.normal, shape.lateral, shape.roll];
        return [...vector, ...(energy.kind === "free" ? [0, 0, 0] : [1, energy.target, energy.accel])];
    });
}

export async function loadPublication(target: Target, mutant?: string) {
    const { policyPublication } = await loadPolicyTransfers(target, ["policyPublication"], { mutant });
    return (id: string, initial: State, intents: readonly Intent[], rate: number, c: RideConstants) => {
        const capacity = (intents.length + 1) * TICK_BYTES;
        const source = Float64Array.from([...header(initial, rate, c), Number(c.heartToRail !== undefined), capacity,
            ...intentWords(intents)]);
        const metadata = 18 + 2 * Object.keys(TICK_LANES).length;
        const output = new Float64Array(metadata + capacity / Float64Array.BYTES_PER_ELEMENT);
        const rows = new Uint32Array(output.buffer, metadata * Float64Array.BYTES_PER_ELEMENT);
        // Detect any write outside the published prefix, even a zero fill.
        rows.fill(0xffffffff);
        const message = new Uint8Array(256);
        const length = policyPublication(source, intents.length, output, message);
        return { metadata: output.subarray(0, metadata), rows, diagnostic: decodeMessage(id, length, message) };
    };
}

export async function loadShaped(target: Target) {
    const { shapedTrace } = await loadTarget(target);
    return (id: string, doc: LaneDocument) => {
        const result = runFields(shapedTrace, id, encodeFields(doc), doc);
        return { ...result, rows: canonicalRows(result.text) };
    };
}

export function runFields(call: Transfer, id: string, decoded: string,
    { length, initial, constants }: { length: number; initial: Omit<State, "distance">; constants: RideConstants }):
    { text: string; trace?: PolicyTrace } {
    const fields = new TextEncoder().encode(decoded);
    // Room for four lanes of regions and samples plus one intent per tick.
    const capacity = 1024 + 512 * length;
    const source = new Float64Array(19 + Math.ceil(fields.byteLength / 8));
    source.set([...header({ ...initial, distance: 0 }, 100, constants), length, fields.byteLength, capacity]);
    new Uint8Array(source.buffer, 19 * 8).set(fields);
    const output = new Float64Array(2 + 14 + 13 * length), message = new Uint8Array(256 + capacity);
    const bytes = call(source, source.length, output, message);
    const text = decodeMessage(id, bytes, message.subarray(256));
    if (!text) throw new Error(`${id}: missing regions or error`);
    if (output[0] === 1) return { text };
    check(id, "decoded-field status", output[0], 0);
    return { text, trace: decodeTrace(id, length, output.subarray(2), decodeMessage(id, output[1], message.subarray(0, 256))) };
}

function decodeMessage(id: string, length: number, message: Uint8Array) {
    if (!Number.isInteger(length) || length < 0 || length > message.length) throw new Error(`${id} invalid diagnostic length ${length}`);
    return length ? new TextDecoder("utf-8", { fatal: true }).decode(message.subarray(0, length)) : undefined;
}

function decodeTrace(id: string, length: number, output: Float64Array, diagnostic?: string): PolicyTrace {
    const [count, stop, tick, need, have] = output;
    if (!Number.isInteger(count) || count < 0 || count > length) throw new Error(`${id} invalid accepted count ${count}`);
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
}

const quantities = {
    normalG: 0, lateralG: 1, pitchRadPerSecond: 2, yawRadPerSecond: 3, rollRadPerSecond: 4,
    pitchRadPerMeter: 5, yawRadPerMeter: 6, rollRadPerMeter: 7, free: 8, speedMps: 9,
};

export async function loadRegions(target: Target) {
    const { regionTrace } = await loadTarget(target);
    return (id: string, length: number, lanes: PrescriptionLanes, initial: State, rate: number, c: RideConstants):
        { error: string; intents?: never; trace?: never } | { error?: never; intents: Intent[]; trace: PolicyTrace } => {
        const words = [...header(initial, rate, c), length];
        const samples = (value: number | readonly number[]) => {
            if (typeof value === "number") words.push(-1, value);
            else {
                words.push(value.length);
                for (const n of value) words.push(n);
            }
        };
        for (const lane of [lanes.pitch, lanes.yaw, lanes.roll, lanes.speed]) {
            words.push(lane.length);
            for (const region of lane) {
                words.push(region.start, region.end, quantities[region.quantity]);
                if (region.quantity === "free") continue;
                samples("value" in region ? region.value : region.values);
                if ("accelerationLimit" in region) samples(region.accelerationLimit);
            }
        }
        const source = Float64Array.from(words);
        const traceStart = 1 + 7 * length;
        const output = new Float64Array(traceStart + 14 + 13 * length), message = new Uint8Array(256);
        const bytes = regionTrace(source, source.length, output, message);
        const diagnostic = decodeMessage(id, bytes, message);
        if (output[0] === 1 && diagnostic) return { error: diagnostic };
        check(id, "resolution status", output[0], 0);
        const intents: Intent[] = [];
        for (let i = 1; i < traceStart; i += 7) {
            const [tag, x, y, z, energyTag, speed, accel] = output.subarray(i, i + 7);
            const shape = tag === 0 ? { kind: "rates", omega: [x, y, z] } as const
                : tag === 1 ? { kind: "geometry", radiansPerMeter: [x, y, z] } as const
                : tag === 2 ? { kind: "forces", normal: x, lateral: y, roll: z } as const : undefined;
            const energy = energyTag === 0 ? { kind: "free" } as const
                : energyTag === 1 ? { kind: "driven", target: speed, accel } as const : undefined;
            if (!shape || !energy) throw new Error(`${id} tick ${intents.length}: invalid intent tags (${tag}, ${energyTag})`);
            intents.push({ shape, energy });
        }
        return { intents, trace: decodeTrace(id, length, output.subarray(traceStart), diagnostic) };
    };
}
