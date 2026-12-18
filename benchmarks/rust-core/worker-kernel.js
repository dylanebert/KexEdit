// The same import-free release benchmark module runs in the page and each worker.
export async function kernel(module) {
    const { init, memory, worker_solve } = (await WebAssembly.instantiate(module)).exports;
    init();
    return (ids, corrupt = false) => {
        const start = performance.now();
        let copyMs = 0;
        const results = ids.map((id) => {
            const span = worker_solve(id);
            const offset = Number(span & 0xffffffffn);
            const len = Number(span >> 32n);
            const copying = performance.now();
            const bytes = new Uint8Array(memory.buffer, offset, len).slice();
            copyMs += performance.now() - copying;
            if (corrupt && id === 1) bytes[44] ^= 1;
            return { id, bytes };
        });
        return { results, localMs: performance.now() - start, copyMs };
    };
}
