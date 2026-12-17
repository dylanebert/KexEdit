// Pass json-members.ts extracted from the pin in docs/rust-core-inventory.md.
import { pathToFileURL } from "node:url";

const { parseUniqueJson } = await import(pathToFileURL(process.argv[2]!).href);
const units = (s: string) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));
const bits = new DataView(new ArrayBuffer(8));
function encode(value: unknown): unknown {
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

const cases = await Bun.file(new URL("./json-envelope-cases.jsonl", import.meta.url)).text();
for (const line of cases.trimEnd().split("\n")) {
    const [name, input] = JSON.parse(line) as [string, string | [string, number, string]];
    if (process.argv[3] && process.argv[3] !== name) continue;
    const text = typeof input === "string" ? input : input[0] + "0".repeat(input[1]) + input[2];
    class Diagnostic { constructor(readonly data: unknown) {} }
    let result;
    try {
        result = ["ok", encode(parseUniqueJson(text, (path: string, key: string) => {
            throw new Diagnostic(["duplicate", units(path), units(key)]);
        }, () => { throw new Diagnostic(["malformed"]); }))];
    } catch (error) {
        if (!(error instanceof Diagnostic)) throw error;
        result = error.data;
    }
    console.log(JSON.stringify([name, result]));
}
