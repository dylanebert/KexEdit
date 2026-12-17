// Run from the repository root with a checkout of the pin (see README.md).
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { encode, units } from "./encode-json";
import { envelopeBytes, type Input } from "./file-envelope-input";

const pin = resolve(process.argv[2]!);
const source = await Bun.file(resolve(pin, "src/authoring/document.ts")).text();
const { parseUniqueJson } = await import(pathToFileURL(resolve(pin, "src/authoring/json-members.ts")).href);
function extract(start: string, end: string) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    if (from < 0 || to < 0) throw new Error(`Missing pinned source: ${start} through ${end}`);
    return source.slice(from, to);
}

// Run the pin's envelope and dispatch, replacing only the destinations so
// validation cannot normalize the fields or reject incomplete payloads.
const boundary = new Bun.Transpiler({ loader: "ts" }).transformSync([
    extract("function invalid(", "function fields("),
    extract("function parseRide(", "function readSampledDocument("),
    extract("function validateSavedRide(", "/** Open a legacy force/driven document."),
].join("\n").replace("export function openSavedRide", "function openSavedRide"));
const destination = (version: number) => (fields: object) => [version, encode(fields)];
const open = new Function("parseUniqueJson", "validateRide", "readBodyRateDocument", "readHandoffDocument",
    "readLaneDocument", "readSampledDocument", `${boundary}\nreturn openSavedRide;`)(parseUniqueJson,
    (fields: { version: number }) => destination(fields.version)(fields), ...[3, 4, 5, 6].map(destination));

const cases = await Bun.file(new URL("./file-envelope-cases.jsonl", import.meta.url)).text();
for (const line of cases.trimEnd().split("\n")) {
    const [name, input] = JSON.parse(line) as [string, Input];
    const text = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true }).decode(await envelopeBytes(input, pin));
    let result;
    try {
        const [version, fields] = open(text);
        // A successful stamped envelope has revision 1; an unmarked one is 0.
        result = ["ok", Object.hasOwn(JSON.parse(text), "kex") ? 1 : 0, version, fields];
    } catch (error) {
        if (!(error instanceof Error) || !error.message.startsWith("ride document ")) throw error;
        result = ["error", units(error.message)];
    }
    console.log(JSON.stringify([name, result]));
}
