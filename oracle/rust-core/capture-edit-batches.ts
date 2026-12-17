// Run against a checkout or archive of the inventory pin.
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { encode } from "./encode-json";
import type { RideOp } from "../../src/authoring/ops";

const pin = process.argv[2]!;
const load = (module: string) => import(pathToFileURL(resolve(pin, `src/authoring/${module}.ts`)).href);
const { openSavedRide, saveKex } = await load("document") as typeof import("../../src/authoring/document");
const { applyOps } = await load("ops") as typeof import("../../src/authoring/ops");
const read = (file: string) => Bun.file(new URL(file, import.meta.url)).text();
const source = openSavedRide(await read("./edit-batch-ride.kex"));
if (source.version !== 5) throw new Error("expected v5 source");
const original = saveKex(source);
const lines = (await read("./edit-batch-cases.jsonl")).trimEnd().split("\n");
const control = process.argv.includes("--forward-control");
for (const line of control ? lines.slice(0, 1) : lines) {
    const { name, ops }: { name: string; ops: RideOp[] } = JSON.parse(line);
    let edit;
    let error: string | undefined;
    try {
        edit = applyOps(source, ops);
    } catch (cause) {
        if (!(cause instanceof Error)) throw cause;
        error = cause.message;
    }
    const unchanged = saveKex(source);
    if (unchanged !== original) throw new Error(`${name}: pin mutated the source`);
    if (edit === undefined) {
        if (control) throw new Error(`${name}: forward edit failed: ${error}`);
        console.log(JSON.stringify({ name, error, unchanged }));
        continue;
    }
    const edited = saveKex(edit.document);
    const reopened = openSavedRide(edited);
    if (reopened.version !== 5) throw new Error(`${name}: expected v5 result`);
    if (control) {
        try {
            applyOps(reopened, [...edit.inverse].reverse());
        } catch (cause) {
            if (name !== "dependent replacements" || !(cause instanceof Error)
                || cause.message !== 'op 0: stale old value at ["initial","speed"]') throw cause;
            console.log(`${name}: forward-order undo refused: ${cause.message}`);
            continue;
        }
        throw new Error(`${name}: forward-order undo unexpectedly succeeded`);
    }
    const inverse = encode(edit.inverse);
    const { rawJSON } = JSON as typeof JSON & { rawJSON(text: string): object };
    const inverseText = JSON.stringify(edit.inverse, (_, value) => Object.is(value, -0) ? rawJSON("-0") : value) + "\n";
    const restored = saveKex(applyOps(reopened, edit.inverse).document);
    if (restored !== original) throw new Error(`${name}: pin undo changed bytes`);
    console.log(JSON.stringify({ name, edited, inverse, restored, inverseText }));
}
