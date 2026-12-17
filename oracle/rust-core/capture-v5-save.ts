// From the repository root: bun oracle/rust-core/capture-v5-save.ts /path/to/pin
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { encodeFields } from "./encode-v5-fields";

const pin = resolve(process.argv[2]!);
const { openSavedRide, saveKex, saveRide } = await import(pathToFileURL(resolve(pin, "src/authoring/document.ts")).href);
const read = (file: string) => Bun.file(new URL(file, import.meta.url)).text();
const rows = async <T>(file: string): Promise<T[]> => (await read(file)).trimEnd().split("\n").map(line => JSON.parse(line));
for (const corpus of ["lane-document", "ride-state"]) {
    const cases = new Map(await rows<[string, string]>(`./${corpus}-cases.jsonl`));
    for (const [name, [verdict]] of await rows<[string, ["ok" | "error"]]>(`./${corpus}-reference.jsonl`)) {
        if (verdict !== "ok") continue;
        const text = cases.get(name);
        if (text === undefined) throw new Error(`Missing validation case: ${name}`);
        capture(name, text);
    }
}
for (const [name, text] of await rows<[string, string]>("./v5-save-numeric.jsonl")) capture(name, text);
for (const file of ["first-drop.kex", "first-drop.ride.json"]) {
    capture(file, await Bun.file(resolve(pin, "src/authoring", file)).text());
}

function capture(name: string, text: string) {
    const doc = openSavedRide(text);
    if (doc.version !== 5) throw new Error(`${name}: expected v5`);
    const kex = saveKex(doc);
    const ride = saveRide(doc);
    for (const output of [kex, ride]) {
        const reopened = openSavedRide(output);
        if (saveKex(reopened) !== kex || saveRide(reopened) !== ride) {
            throw new Error(`${name}: pinned reopen changed bytes`);
        }
    }
    console.log(JSON.stringify([name, text, kex, ride, encodeFields(doc)]));
}
