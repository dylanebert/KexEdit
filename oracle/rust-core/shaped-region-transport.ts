import type { LaneDocument } from "../../src/authoring/document";

export const decimal = (value: number) => Object.is(value, -0) ? "-0" : String(value);

export function encodeFields(doc: LaneDocument): string {
    const { length, initialLanes, transitions, energy } = doc;
    const fields = [length, ...(["pitch", "yaw", "roll", "speed"] as const).flatMap(lane => {
        const seed = initialLanes[lane];
        return seed ? [seed.quantity, decimal(seed.value)] : ["none"];
    }), energy.kind, ...(energy.kind === "driven" ? [decimal(energy.target), decimal(energy.accel)] : []),
    transitions.length, ...transitions.flatMap(({ lane, start, end, to, shape: { id, params } }) => {
        const head = [lane, start, end, decimal(to), id];
        if (params === null) return [...head, "null"];
        if (Array.isArray(params) && params.length === 2 && typeof params[0] === "number" && typeof params[1] === "number") {
            return [...head, "pair", decimal(params[0]), decimal(params[1])];
        }
        throw new Error(`unexpected fixture parameters for ${id}`);
    })];
    return fields.join(" ");
}

export function canonicalRows(text: string): string[] {
    // Rust and JS may spell the same binary64 differently, especially -0.
    return text.trimEnd().split("\n").map(row => row.startsWith("error ") ? row
        : row.split(" ").map(token => Number.isFinite(Number(token)) ? decimal(Number(token)) : token).join(" "));
}

