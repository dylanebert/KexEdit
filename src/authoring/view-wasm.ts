import { type Path, type PathHeader, readPath } from "../path/path";
import type { Refusal } from "../trajectory/policies";
import { type Trajectory, type TrajectoryHeader, readTrajectory } from "../trajectory/trajectory";

export interface SolvedRide {
    version: number;
    /** Authored length, including any unsolved tail. */
    length: number;
    trajectory: Trajectory;
    refusal?: Refusal;
    /** An initial-only refusal has no executable path. */
    path?: { generation: number; path: Path };
}

type WireRefusal = Omit<Extract<Refusal, { lane: "forces" }>, "need" | "have">
    | Omit<Extract<Refusal, { lane: "energy" }>, "need" | "have">;
interface Header {
    version: number;
    length: number;
    trajectory: TrajectoryHeader;
    path: { generation: number; header: PathHeader } | null;
    refusal: (WireRefusal & { need: string; have: string }) | null;
}

interface ViewExports extends WebAssembly.Exports {
    memory: WebAssembly.Memory;
    view_input_alloc(length: number): number;
    view_input_free(pointer: number, length: number): void;
    view_solve(pointer: number, length: number): number;
    view_result_span(handle: number, stream: number): bigint;
    view_result_free(handle: number): void;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const refusalNumber = (value: string) => value === "inf" ? Infinity : value === "-inf" ? -Infinity : Number(value);

/** Create a synchronous saved-text reader from the trusted production module.
 * Each reader has its own unshared memory. Returned headers and streams belong
 * to the caller, never to the instance, even after a later solve or failure.
 */
export function createSavedRideReader(module: WebAssembly.Module): (text: string) => SolvedRide {
    const wasm = new WebAssembly.Instance(module).exports as ViewExports;
    function bytes(handle: number, stream: number, alignment = 1): Uint8Array<ArrayBuffer> {
        const span = wasm.view_result_span(handle, stream);
        const start = Number(span & 0xffffffffn), length = Number(BigInt.asUintN(64, span) >> 32n);
        if (start % alignment || length % alignment) throw new Error("misaligned saved-ride stream");
        return new Uint8Array(wasm.memory.buffer, start, length);
    }
    function floats(handle: number, stream: number): Float32Array<ArrayBuffer> {
        // Copy bytes, not float values. No numerical conversion or WASM view escapes.
        return new Float32Array(bytes(handle, stream, Float32Array.BYTES_PER_ELEMENT).slice().buffer);
    }
    return text => {
        // Do not let TextEncoder silently replace lone UTF-16 surrogates with U+FFFD.
        // JSON escape sequences are ASCII and go through unchanged.
        if (/[\uD800-\uDFFF]/u.test(text)) throw new Error("ride text: expected Unicode scalar values");
        const input = encoder.encode(text);
        const ptr = wasm.view_input_alloc(input.length);
        let result: number;
        try {
            new Uint8Array(wasm.memory.buffer, ptr >>> 0, input.length).set(input);
            result = wasm.view_solve(ptr, input.length);
        } finally {
            wasm.view_input_free(ptr, input.length);
        }
        try {
            const error = bytes(result, 3, 2);
            if (error.length) {
                // TextDecoder would replace unpaired surrogates in raw parser diagnostics.
                const units = new DataView(error.buffer, error.byteOffset, error.byteLength);
                let message = "";
                for (let i = 0; i < units.byteLength; i += 2) message += String.fromCharCode(units.getUint16(i, true));
                throw new Error(message);
            }
            const h: Header = JSON.parse(decoder.decode(bytes(result, 0)));
            return {
                version: h.version, length: h.length,
                trajectory: readTrajectory({ header: h.trajectory, ticks: floats(result, 1) }),
                path: h.path ? { generation: h.path.generation, path: readPath({
                    header: h.path.header, poses: floats(result, 2),
                }) } : undefined,
                refusal: h.refusal ? { ...h.refusal,
                    need: refusalNumber(h.refusal.need), have: refusalNumber(h.refusal.have),
                } : undefined,
            };
        } finally {
            wasm.view_result_free(result);
        }
    };
}
