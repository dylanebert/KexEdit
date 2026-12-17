export const units = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));
const bits = new DataView(new ArrayBuffer(8));
export function encode(value: unknown): unknown {
    if (typeof value === "number") {
        bits.setFloat64(0, value);
        return ["number", bits.getBigUint64(0).toString(16).padStart(16, "0")];
    }
    if (typeof value === "string") return ["string", units(value)];
    if (Array.isArray(value)) return ["array", value.map(encode)];
    if (value !== null && typeof value === "object") {
        // Compare the decoded mapping; source order is checked by duplicate diagnostics.
        return ["object", Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
            .map(([key, item]) => [units(key), encode(item)])];
    }
    return value;
}
