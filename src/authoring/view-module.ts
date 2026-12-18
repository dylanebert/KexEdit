import wasmUrl from "./rust/target/wasm32-unknown-unknown/release/kexedit_view.wasm?url&no-inline";
import { createSavedRideReader } from "./view-wasm";

let compiled: Promise<WebAssembly.Module> | undefined;

/** Share compiled code, not the instance or its publications. */
export async function loadSavedRideReader() {
    compiled ??= (async () => {
        const response = await fetch(wasmUrl);
        if (!response.ok) throw new Error(`Cannot load saved-ride WASM (${response.status})`);
        return WebAssembly.compile(await response.arrayBuffer());
    })().catch(error => {
        compiled = undefined;
        throw error;
    });
    return createSavedRideReader(await compiled);
}
