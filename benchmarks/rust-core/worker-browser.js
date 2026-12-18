import { chromium } from 'playwright';

const [wasm, mode] = process.argv.slice(2);
const files = new Map([
    ['/kernel.wasm', [Bun.file(wasm), 'application/wasm']],
    ...['worker-page.js', 'worker-kernel.js', 'worker-thread.js'].map((name) => [
        `/${name}`, [Bun.file(new URL(name, import.meta.url)), 'text/javascript'],
    ]),
]);
const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(request) {
        const path = new URL(request.url).pathname;
        if (['/isolated', '/unisolated', '/blocked'].includes(path)) {
            const headers = new Headers({ 'Content-Type': 'text/html' });
            if (path !== '/unisolated') {
                headers.set('Cross-Origin-Opener-Policy', 'same-origin');
                headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
            }
            if (path === '/blocked') headers.set('Content-Security-Policy', "worker-src 'none'");
            return new Response('<!doctype html><title>Rust core worker benchmark</title>', { headers });
        }
        const file = files.get(path);
        return file ? new Response(file[0], { headers: {
            'Content-Type': file[1], 'Cross-Origin-Embedder-Policy': 'require-corp',
        } }) : new Response(null, { status: 404 });
    },
});
let browser;
try {
    browser = await chromium.launch();
    const corrupt = mode === 'corrupt';
    let baselineDigest;
    for (const route of corrupt ? ['isolated'] : ['isolated', 'unisolated', 'blocked']) {
        const page = await browser.newPage();
        try {
            await page.goto(new URL(route, server.url).href);
            const result = await page.evaluate(async (corrupt) => (await import('/worker-page.js')).measure(corrupt), corrupt);
            const reason = route === 'isolated' ? null : route === 'blocked' ? 'startup failed:' : 'not isolated';
            if (result.isolated !== (route !== 'unisolated') || result.lanes !== (reason ? 0 : 4) ||
                (reason ? !result.reason?.startsWith(reason) : result.reason !== null)) {
                throw new Error(`${route}: unexpected route: ${JSON.stringify(result)}`);
            }
            // Each page compares full ordered bytes to its own main-thread run.
            baselineDigest ??= result.sha256;
            if (baselineDigest !== result.sha256) throw new Error(`${route}: ordered output digest mismatch`);
            console.log(JSON.stringify({ chromium: browser.version(), route, ...result }));
        } finally {
            await page.close();
        }
    }
} finally {
    await browser?.close();
    server.stop(true);
}
