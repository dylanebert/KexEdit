// Run against a checkout or archive of the inventory pin.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { rawCases, type Reply } from "./edit-raw-input";
import { units } from "./encode-json";

const load = (module: string) => import(pathToFileURL(resolve(process.argv[2]!, `src/authoring/${module}.ts`)).href);
const { openSavedRide, saveKex } = await load("document") as typeof import("../../src/authoring/document");
const { rideSession } = await load("verbs") as typeof import("../../src/authoring/verbs");
const temp = await mkdtemp(`${tmpdir()}/kexedit-edit-pin-`);
try {
    for (const { name, ride, verb, ops } of await rawCases()) {
        const file = `${temp}/ride.kex`;
        await Bun.write(file, ride);
        let document;
        try {
            document = openSavedRide(ride);
        } catch (error) {
            if (!(error instanceof Error)) throw error;
            console.log(JSON.stringify({ name, reply: { error: units(error.message) } }));
            continue;
        }
        const result = await rideSession(file, document)(verb, [ops]);
        const saved = await Bun.file(file).text();
        let reply: Reply;
        let restored: string | undefined;
        if ("error" in result) {
            if (saved !== ride) throw new Error(`${name}: refusal changed the file`);
            reply = { error: units(result.error), unchanged: document.version === 5 ? saveKex(document) : undefined };
        } else if (verb === "apply") {
            reply = { edited: saved, inverse: result.stdout };
            const undo = await rideSession(file, openSavedRide(saved))("undo", [result.stdout]);
            if ("error" in undo || undo.stdout !== saveKex(document) || await Bun.file(file).text() !== undo.stdout) {
                throw new Error(`${name}: pin failed to restore canonical bytes`);
            }
            restored = undo.stdout;
        } else {
            reply = { edited: result.stdout };
        }
        console.log(JSON.stringify({ name, reply, restored }));
    }
} finally {
    await rm(temp, { recursive: true, force: true });
}
