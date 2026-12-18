import { readFile } from "node:fs/promises";
import { createSavedRideReader } from "./view-wasm";

const artifact = new URL("./rust/target/wasm32-unknown-unknown/release/kexedit_view.wasm", import.meta.url);

export async function loadHeadlessRideReader() {
    const bytes = await readFile(artifact).catch(error => {
        if (error.code === "ENOENT") throw new Error("Saved-ride WASM is missing; run bun run build:view");
        throw error;
    });
    return createSavedRideReader(await WebAssembly.compile(bytes));
}
