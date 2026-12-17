// Pass json-members.ts extracted from the pin in docs/rust-core-inventory.md.
import { pathToFileURL } from "node:url";

import { encode, units } from "./encode-json";

const { parseUniqueJson } = await import(pathToFileURL(process.argv[2]!).href);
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
