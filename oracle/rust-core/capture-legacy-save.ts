// From the repository root: bun oracle/rust-core/capture-legacy-save.ts /path/to/pin
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { encodeFields } from "./encode-v5-fields";

const { openSavedRide, saveKex, saveRide } = await import(pathToFileURL(resolve(process.argv[2]!, "src/authoring/document.ts")).href);
const rows = async <T>(file: string): Promise<T[]> => (await Bun.file(new URL(file, import.meta.url)).text())
    .trimEnd().split("\n").map(line => JSON.parse(line));
for (const group of ["v1", "v2", "v3-v4"]) {
    const cases = new Map(await rows<[string, string]>(`./legacy-${group}-cases.jsonl`));
    for (const [name, [verdict, fields]] of await rows<[string, [string, unknown]]>(`./legacy-${group}-reference.jsonl`)) {
        if (verdict !== "ok") continue;
        const text = cases.get(name);
        if (text === undefined) throw new Error(`${group}/${name}: missing input`);
        const doc = openSavedRide(text);
        const kex = saveKex(doc);
        const ride = saveRide(doc);
        for (const output of [kex, ride]) {
            const reopened = openSavedRide(output);
            if (saveKex(reopened) !== kex || saveRide(reopened) !== ride ||
                JSON.stringify(encodeFields(reopened)) !== JSON.stringify(fields)) {
                throw new Error(`${group}/${name}: pinned reopen changed fields or bytes`);
            }
        }
        console.log(JSON.stringify([`${group}/${name}`, kex, ride]));
    }
}
