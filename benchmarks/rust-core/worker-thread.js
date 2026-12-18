import { kernel } from './worker-kernel.js';

let solve;
self.onmessage = async ({ data }) => {
    try {
        if (data.module) {
            solve = await kernel(data.module);
            self.postMessage({ ready: true });
        } else {
            const reply = solve(data.ids, data.corrupt);
            const transfer = reply.results.map(({ bytes }) => bytes.buffer);
            reply.sentAt = performance.timeOrigin + performance.now();
            self.postMessage(reply, transfer);
        }
    } catch (error) {
        self.postMessage({ error: String(error) });
    }
};
