// From the repository root: bun oracle/rust-core/capture-lane-document.ts /path/to/pin
// Captured with Bun 1.4.5 against the inventory pin with its dependencies installed.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { units } from "./encode-json";
import { encodeFields } from "./encode-v5-fields";

const { openSavedRide } = await import(pathToFileURL(resolve(process.argv[2]!, "src/authoring/document.ts")).href);
const cases = await Bun.file(new URL("./lane-document-cases.jsonl", import.meta.url)).text();
for (const line of cases.trimEnd().split("\n")) {
    const [name, text] = JSON.parse(line) as [string, string];
    if (process.argv[3] && name !== process.argv[3]) continue;
    let result;
    try {
        result = ["ok", encodeFields(openSavedRide(text))];
    } catch (error) {
        if (!(error instanceof Error) || !error.message.startsWith("ride document ")) throw error;
        result = ["error", units(error.message)];
    }
    console.log(JSON.stringify([name, result]));
}
