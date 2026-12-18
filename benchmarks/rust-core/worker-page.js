import { kernel } from './worker-kernel.js';

const ids = Array.from({ length: 16 }, (_, id) => id);
const lanes = 4;

function request(worker, data) {
    return new Promise((resolve, reject) => {
        const finish = (callback, value) => {
            clearTimeout(timer);
            worker.onmessage = worker.onerror = worker.onmessageerror = null;
            callback(value);
        };
        const fail = (message) => finish(reject, new Error(message));
        const timer = setTimeout(() => fail('worker reply timed out'), 5000);
        worker.onerror = (event) => {
            event.preventDefault();
            fail(event.message || 'worker script blocked');
        };
        worker.onmessageerror = () => fail('worker reply could not be decoded');
        worker.onmessage = ({ data }) => {
            const receivedAt = performance.timeOrigin + performance.now();
            if (data.error) fail(data.error);
            else finish(resolve, { ...data, receivedAt });
        };
        try {
            worker.postMessage(data);
        } catch (error) {
            fail(String(error));
        }
    });
}

function verify(results, baseline) {
    if (results.length !== baseline.length) throw new Error('job count');
    for (const [index, { id, bytes }] of results.entries()) {
        if (id !== index) throw new Error(`job order: ${id} at index ${index}`);
        const expected = baseline[index].bytes;
        if (bytes.length !== expected.length) throw new Error(`job ${id}: byte length`);
        for (let offset = 0; offset < bytes.length; ++offset) {
            if (bytes[offset] === expected[offset]) continue;
            const header = new DataView(expected.buffer);
            const tickEnd = 12 + 64 * header.getUint32(0, true);
            const checkpointEnd = tickEnd + 72 * header.getUint32(8, true);
            const field = offset < 4 ? 'tick count' : offset < 8 ? 'pose count' :
                offset < 12 ? 'checkpoint count' : offset < tickEnd && Math.floor((offset - 12) % 64 / 4) === 8 ? 'tick speed' :
                offset < tickEnd ? 'tick rows' : offset < checkpointEnd ? 'checkpoints' :
                offset < checkpointEnd + 24 ? 'path header' : 'poses';
            throw new Error(`job ${id}: ${field} differs at byte ${offset}`);
        }
    }
}

export async function measure(corrupt) {
    let start = performance.now();
    const response = await fetch('/kernel.wasm');
    const module = await WebAssembly.compileStreaming(response);
    const loadMs = performance.now() - start;
    start = performance.now();
    const single = await kernel(module);
    const singleStartupMs = performance.now() - start;
    start = performance.now();
    const baseline = single(ids).results;
    const singleFirstMs = performance.now() - start;

    const workers = [];
    const cores = navigator.hardwareConcurrency;
    let reason = !crossOriginIsolated ? 'not isolated' :
        typeof Worker !== 'function' || cores < lanes ? 'workers unavailable' : null;
    start = performance.now();
    if (!reason) {
        try {
            for (let i = 0; i < lanes; ++i) workers.push(new Worker('./worker-thread.js', { type: 'module' }));
            await Promise.all(workers.map((worker) => request(worker, { module }).then((reply) => {
                if (!reply.ready) throw new Error('missing ready acknowledgement');
            })));
        } catch (error) {
            reason = `startup failed: ${error.message}`;
            for (const worker of workers.splice(0)) worker.terminate();
        }
    }
    const poolStartupMs = performance.now() - start;
    async function batch(parallel, corrupt = false) {
        const start = performance.now();
        const replies = parallel ? await Promise.all(workers.map((worker, lane) => request(worker, {
            ids: ids.filter((id) => id % lanes === lane), corrupt,
        }))) : [single(ids)];
        const results = replies.flatMap(({ results }) => results).sort((a, b) => a.id - b.id);
        const wallMs = performance.now() - start;
        return { results, wallMs,
            dispatchHandoffResidualMs: wallMs - Math.max(...replies.map((r) => r.localMs)),
            copyMsSum: replies.reduce((sum, r) => sum + r.copyMs, 0),
            // Transfer-list delivery plus scheduling on the receiving event loop, not a memcpy time.
            deliveryMsMax: parallel ? Math.max(...replies.map((r) => r.receivedAt - r.sentAt)) : null };
    }
    try {
        const parallel = workers.length > 0;
        if (corrupt && !parallel) throw new Error(`negative control requires real workers: ${reason} (cores=${cores})`);
        const { results, wallMs: firstBatchMs } = await batch(parallel, corrupt);
        verify(results, baseline);
        const outputBytes = results.reduce((sum, { bytes }) => sum + bytes.length, 0);
        const samples = { single: [], route: [] };
        for (let round = 0; round < (parallel ? 9 : 1); ++round) {
            for (const route of round % 2 ? ['route', 'single'] : ['single', 'route']) {
                const { results, ...timing } = await batch(route === 'route' && parallel);
                verify(results, baseline);
                samples[route].push(timing);
            }
        }
        // Tie fallback pages to the isolated page's ordered result, outside the timer.
        const bundle = new Uint8Array(outputBytes);
        let offset = 0;
        for (const { bytes } of results) {
            bundle.set(bytes, offset);
            offset += bytes.length;
        }
        const digest = await crypto.subtle.digest('SHA-256', bundle);
        const sha256 = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
        return { isolated: crossOriginIsolated, cores, lanes: workers.length, reason, jobs: ids.length,
            outputBytes, sha256, loadMs, singleStartupMs, singleFirstMs, poolStartupMs, firstBatchMs, samples };
    } finally {
        for (const worker of workers) worker.terminate();
    }
}
