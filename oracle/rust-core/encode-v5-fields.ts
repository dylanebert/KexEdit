const bits = new DataView(new ArrayBuffer(8));
export function encodeFields(value: unknown): unknown {
    if (typeof value === "number") {
        bits.setFloat64(0, value);
        return bits.getBigUint64(0).toString(16).padStart(16, "0");
    }
    if (Array.isArray(value)) return value.map(encodeFields);
    if (value !== null && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encodeFields(item)]));
    }
    return value;
}
