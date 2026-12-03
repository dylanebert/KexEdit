import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer, request, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { preview } from "vite";
import { createTargetTransition, setKey, setTargetShape } from "./commands";
import { openRide, saveRide, solveRide } from "./document";

const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
const straight = fileURLToPath(new URL("./straight.ride.json", import.meta.url));
const prefix = "/__kexedit/live";
const html = "<!doctype html><title>Preview fixture</title>";

function launch(root: string, handle: string, ride = straight) {
    return Bun.spawn([process.execPath, cli, "live", "serve", ride, "--handle", handle], {
        cwd: root, stdin: "ignore", stdout: "pipe", stderr: "pipe",
    });
}

async function published(child: ReturnType<typeof launch>, handle: string) {
    for (let i = 0; i < 100; i++) {
        const text = await Bun.file(handle).text().catch(() => "");
        if (text.endsWith("\n")) return JSON.parse(text) as { origin: string; token: string };
        if (child.exitCode !== null) throw new Error("live preview exited before publishing a handle");
        await Bun.sleep(10);
    }
    throw new Error("live handle was not published");
}

async function failed(child: ReturnType<typeof launch>, diagnostic: string) {
    expect(await child.exited).toBe(1);
    expect((await new Response(child.stderr).text()).includes(diagnostic)).toBe(true);
}

async function withPreview(run: (root: string, spawn: (handle: string, ride?: string) => ReturnType<typeof launch>) => Promise<void>) {
    const root = await mkdtemp(join(tmpdir(), "kexedit-live-"));
    const children: ReturnType<typeof launch>[] = [];
    try {
        await run(root, (handle, ride) => {
            const child = launch(root, handle, ride);
            children.push(child);
            return child;
        });
    } finally {
        for (const child of children) child.kill();
        await Promise.all(children.map(child => child.exited));
        await rm(root, { recursive: true, force: true });
    }
}

test("real preview hosts one private live ride, only when opted in", async () => {
    await withPreview(async (root, spawn) => {
        const fails = (handle: string, diagnostic: string) => failed(spawn(handle), diagnostic);
        async function start(handle: string) {
            const child = spawn(handle);
            return { ...await published(child, handle), child };
        }
        const dist = join(root, "dist");
        const handle = join(root, "handle.json");
        await fails(handle, "existing build");
        expect(await Bun.file(handle).exists()).toBe(false);
        await mkdir(dist);
        await writeFile(join(dist, "index.html"), html);
        await fails(join(dist, "handle.json"), "outside the preview build");
        const alias = join(root, "alias");
        await symlink(dist, alias);
        await fails(join(alias, "handle.json"), "outside the preview build");
        await writeFile(handle, "keep me");
        await fails(handle, "EEXIST");
        expect(await Bun.file(handle).text()).toBe("keep me");
        await rm(handle);
        const servedAlias = join(dist, "handle.json");
        await symlink(handle, servedAlias);
        await fails(handle, "must not contain symlinks");
        expect(await Bun.file(handle).exists()).toBe(false);
        await rm(servedAlias);

        const normal = await preview({ root, logLevel: "silent", preview: { host: "127.0.0.1", port: 0 } });
        try {
            const normalOrigin = normal.resolvedUrls!.local[0];
            expect(await (await fetch(normalOrigin)).text()).toBe(html);
            expect(await (await fetch(new URL(`${prefix}/snapshot`, normalOrigin))).text()).toBe(html);
        } finally {
            await normal.close();
        }

        const { origin, token, child } = await start(handle);
        const other = await start(join(root, "other.json"));
        expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:[1-9]\d*$/);
        expect(other.origin).not.toBe(origin);
        expect(other.token).not.toBe(token);
        expect((await stat(handle)).mode & 0o777).toBe(0o600);
        expect(await (await fetch(origin)).text()).toBe(html);
        const url = `${origin}${prefix}`;
        const headers = { Authorization: `Bearer ${token}` };
        expect((await fetch(`${url}/snapshot?token=ignored`)).status).toBe(401);
        expect((await fetch(`${url}/snapshot?token=ignored`, { headers })).status).toBe(404);
        expect((await fetch(`${url}/events`)).status).toBe(401);
        expect((await fetch(`${url}/edit`, { method: "POST" })).status).toBe(401);
        expect((await fetch(`${url}/snapshot`, { headers: { ...headers, Origin: "http://localhost" } })).status).toBe(403);
        expect((await fetch(`${url}/snapshot`, { headers: { ...headers, Origin: "null" } })).status).toBe(403);
        expect(await new Promise(resolve => {
            request(`${url}/snapshot`, { headers: { ...headers, Host: "127.0.0.1" } }, res => {
                res.resume();
                resolve(res.statusCode);
            }).end();
        })).toBe(403);
        expect((await fetch(`${other.origin}${prefix}/snapshot`, { headers })).status).toBe(401);

        // Independent loopback requests and streams, with no shared client-side state.
        const a = { ...headers, Origin: origin };
        const b = headers;
        const snapshot = async (headers: HeadersInit) => (await fetch(`${url}/snapshot`, { headers })).json();
        async function edit(headers: HeadersInit, body: object, code = 200) {
            const reply = await fetch(`${url}/edit`, {
                method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
            });
            expect(reply.status).toBe(code);
            return reply.json();
        }
        async function events(headers: HeadersInit) {
            const result = await fetch(`${url}/events`, { headers: { ...headers, "Last-Event-ID": "0" } });
            expect(result.headers.get("Content-Type")).toBe("text/event-stream");
            const reader = result.body!.getReader();
            const decoder = new TextDecoder();
            let pending = "";
            return { close: () => reader.cancel(), read: () => reader.read(), async next() {
                while (!pending.includes("\n\n")) {
                    const { done, value } = await reader.read();
                    if (done) throw new Error("event stream closed");
                    pending += decoder.decode(value, { stream: true });
                }
                const end = pending.indexOf("\n\n");
                expect(pending.slice(0, 6)).toBe("data: ");
                const data = JSON.parse(pending.slice(6, end));
                pending = pending.slice(end + 2);
                return data;
            } };
        }
        const streamA = await events(a);
        const streamB = await events(b);
        const initial = await snapshot(a);
        expect(initial.revision).toBe(0);
        expect(await streamA.next()).toEqual(initial);
        expect(await streamB.next()).toEqual(initial);
        const command = { kind: "set-key", span: 0, property: "normal", key: { tick: 25, value: -1, ease: "hold" } };
        expect(await edit(a, { ...command, revision: 0 })).toEqual({ status: "committed", revision: 1 });
        const changed = await streamA.next();
        expect(await streamB.next()).toEqual(changed);
        expect(await snapshot(b)).toEqual(changed);
        expect(solveRide(changed.document).trajectory.header).toMatchObject({ endReason: "unsatisfiable", endTick: 25 });
        expect(await edit(b, { ...command, revision: 0 }, 409)).toEqual({ status: "stale", revision: 1 });
        for (const bad of [
            { ...command, revision: "1" }, { ...command, revision: 1.5 }, { ...command, revision: 1, extra: true },
            { ...command, revision: 1, kind: "toString" }, { ...command, revision: 1, key: { ...command.key, ease: true } },
            { ...command, revision: 1, span: 9 }, { kind: "undo", revision: 1, receipt: {} },
            { kind: "set-target-shape", start: 25, revision: 1, shape: null },
        ]) expect(await edit(b, bad, 400)).toMatchObject({ status: "invalid" });
        await edit(b, { ...command, revision: 1, extra: "x".repeat(4096) }, 413);
        expect(await edit(b, { ...command, revision: 1 })).toEqual({ status: "unchanged", revision: 1 });
        await streamB.close();
        expect(await edit(b, { kind: "undo", revision: 1 })).toEqual({ status: "committed", revision: 2 });
        const restored = { ...initial, revision: 2 };
        expect(await streamA.next()).toEqual(restored);
        const reconnected = await events(b);
        expect(await reconnected.next()).toEqual(restored);
        expect(await edit(b, { kind: "undo", revision: 2 })).toEqual({ status: "empty", revision: 2 });
        const isolated = await fetch(`${other.origin}${prefix}/snapshot`, { headers: { Authorization: `Bearer ${other.token}` } });
        expect(await isolated.json()).toEqual(initial);
        child.kill("SIGTERM");
        await child.exited;
        for (const stream of [streamA, reconnected]) {
            expect(await stream.read().then(result => result.done, () => true)).toBe(true);
        }
        for (const pipe of [child.stdout, child.stderr]) expect(await new Response(pipe).text()).not.toContain(token);
    });
}, { timeout: 5000 });

async function client(root: string, ...args: (string | number)[]) {
    const child = Bun.spawn([process.execPath, cli, ...args.map(String)], { cwd: root, stderr: "pipe", stdout: "pipe" });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(),
        new Response(child.stderr).text()]);
    return { code, stdout, stderr };
}

test("CLI clients share a refusal and undo, but cannot write from a stale snapshot", () => withPreview(async (root, spawn) => {
    await mkdir(join(root, "dist"));
    await writeFile(join(root, "dist", "index.html"), html);
    const handle = join(root, "session.json");
    const host = spawn(handle);
    const old = await published(host, handle);
    const run = (...args: (string | number)[]) => client(root, "live", ...args);
    const ok = async (...args: (string | number)[]) => {
        const { code, stdout, stderr } = await run(...args);
        expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
        expect(stdout.includes(old.token)).toBe(false);
        return JSON.parse(stdout);
    };
    const a = await ok("snapshot", handle);
    const b = await ok("snapshot", handle);
    expect(a).toEqual(b);
    expect(a.revision).toBe(0);
    expect(await ok("key", "set", handle, "--rev", a.revision, 0, "normal", 25, -1, "hold"))
        .toEqual({ status: "committed", revision: 1 });
    const changed = await ok("snapshot", handle);
    for (const rev of ["1.0000000000000001", "9007199254740992"]) {
        expect(await run("undo", handle, "--rev", rev)).toEqual({ code: 1, stdout: "",
            stderr: "revision: expected a nonnegative safe integer in decimal\n" });
    }
    expect(await run("key", "set", handle, "--rev", b.revision, 0, "normal", 25, 1, "hold"))
        .toEqual({ code: 1, stdout: "", stderr: "live edit: stale (current revision 1)\n" });
    expect(await ok("snapshot", handle)).toEqual(changed);
    const refused = await ok("solve", handle);
    expect(refused).toMatchObject({ revision: 1, length: 100, endTick: 25, endReason: "unsatisfiable", refusal: { tick: 25 } });
    expect(refused.endpoint.distance).toBeCloseTo(1.5, 5);
    expect(await ok("undo", handle, "--rev", refused.revision)).toEqual({ status: "committed", revision: 2 });
    expect(await ok("snapshot", handle)).toEqual({ ...a, revision: 2 });
    const restored = await ok("solve", handle);
    expect(restored).toMatchObject({ revision: 2, endTick: 100, endReason: "complete", refusal: null });
    expect(restored.endpoint.distance).toBeCloseTo(6, 5);
    expect(await ok("undo", handle, "--rev", 2)).toEqual({ status: "empty", revision: 2 });

    host.kill();
    await host.exited;
    expect(await run("solve", handle)).toEqual({ code: 1, stdout: "", stderr: "live request failed\n" });
    const restarted = join(root, "restart.json");
    const fresh = await published(spawn(restarted), restarted);
    // Pair the old token with the new address to test restart even if the port changes.
    await writeFile(handle, JSON.stringify({ origin: fresh.origin, token: old.token }));
    expect(await run("snapshot", handle)).toEqual({ code: 1, stdout: "", stderr: "live handle: session not authorized\n" });
    expect(await ok("snapshot", restarted)).toEqual(a);

    for (const origin of [fresh.origin + "/", fresh.origin + "?", fresh.origin + "#", fresh.origin + "\n",
        fresh.origin.replace("127.0.0.1", "localhost"), fresh.origin.replace("127.0.0.1", "127.1"),
        fresh.origin.replace("://", `://${old.token}@`), "http://127.0.0.1", "http://127.0.0.1:65536"]) {
        await writeFile(handle, JSON.stringify({ origin, token: old.token }));
        expect(await run("snapshot", handle)).toEqual({ code: 1, stdout: "",
            stderr: "live handle: expected a loopback HTTP origin with port and a session token\n" });
    }
}), { timeout: 5000 });

test("CLI changes a live target destination and solves the observed revision", () => withPreview(async (root, spawn) => {
    await mkdir(join(root, "dist"));
    await writeFile(join(root, "dist", "index.html"), html);
    const initial = openRide(await Bun.file(straight).text());
    const accelerated = setKey(initial, { span: 0, property: "accel", key: { tick: 0, value: 4, ease: "hold" } });
    const created = createTargetTransition(accelerated.document, { start: 25, end: 50 });
    const seed = saveRide(setTargetShape(created.document, { start: 25, shape: "linear" }).document);
    const ride = join(root, "seed.ride.json");
    await writeFile(ride, seed);
    const handle = join(root, "session.json");
    await published(spawn(handle, ride), handle);
    const edit = await client(root, "live", "target", "set", handle, "--rev", 0, 25, 7);
    expect(edit).toEqual({ code: 0, stdout: '{"status":"committed","revision":1}\n', stderr: "" });
    const solved = await client(root, "live", "solve", handle);
    expect(solved.code).toBe(0);
    const result = JSON.parse(solved.stdout);
    expect(result).toMatchObject({ revision: 1, endReason: "complete", endTick: 100, endpoint: { speed: 7 } });
    expect(result.endpoint.distance).toBeCloseTo(6.615, 4);
    expect(await Bun.file(ride).text()).toBe(seed);
}), { timeout: 5000 });

test("CLI sends a mutation once and treats an unusable acknowledgement as unknown", () => withPreview(async root => {
    const requests: string[] = [];
    const token = "x".repeat(43);
    let reply: (res: ServerResponse) => void;
    const server = createServer((req, res) => {
        requests.push(`${req.method} ${req.url}`);
        req.resume();
        req.on("end", () => reply(res));
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    try {
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("expected loopback port");
        const handle = join(root, "session.json");
        await writeFile(handle, JSON.stringify({ origin: `http://127.0.0.1:${address.port}`, token }));
        const unknown = { code: 1, stdout: "",
            stderr: "live edit: mutation outcome unknown; read a fresh live snapshot before another edit\n" };
        const replies: ((res: ServerResponse) => void)[] = [
            res => res.end(`not JSON: ${token}`),
            res => res.end(JSON.stringify({ status: "committed", revision: token })),
            res => res.end(JSON.stringify({ status: "committed", revision: 0 })),
            res => res.destroy(),
            res => res.writeHead(307, { Location: "/redirected" }).end(),
        ];
        for (const respond of replies) {
            reply = respond;
            requests.length = 0;
            expect(await client(root, "live", "undo", handle, "--rev", 0)).toEqual(unknown);
            expect(requests).toEqual([`POST ${prefix}/edit`]);
        }
        reply = res => res.end(`not JSON: ${token}`);
        expect(await client(root, "live", "snapshot", handle)).toEqual({ code: 1, stdout: "",
            stderr: "live response: expected JSON\n" });
        reply = res => res.writeHead(400).end(JSON.stringify({ status: "invalid", revision: 0 }));
        expect(await client(root, "live", "undo", handle, "--rev", 0)).toEqual({ code: 1, stdout: "",
            stderr: "live edit: invalid (current revision 0)\n" });
    } finally {
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
}), { timeout: 5000 });

test("live handle separation follows the resolved client output, including aliases", () => withPreview(async (root, spawn) => {
    await writeFile(join(root, "vite.config.mjs"), `export default {
        build: { outDir: "dist" }, environments: { client: { build: { outDir: "client-dist" } } },
    };`);
    await mkdir(join(root, "dist"));
    await writeFile(join(root, "dist", "index.html"), "not the client build");
    const client = join(root, "client-dist");
    await mkdir(client);
    await writeFile(join(client, "index.html"), html);
    const alias = join(root, "client-alias");
    await symlink(client, alias);
    for (const dir of [client, alias]) {
        const handle = join(dir, "handle.json");
        await failed(spawn(handle), "outside the preview build");
        expect(await Bun.file(handle).exists()).toBe(false);
    }
    const handle = join(root, "handle.json");
    const { origin, token } = await published(spawn(handle), handle);
    expect(await (await fetch(origin)).text()).toBe(html);
    const snapshot = await fetch(`${origin}${prefix}/snapshot`, { headers: { Authorization: `Bearer ${token}` } });
    expect(snapshot.status).toBe(200);
    expect(await snapshot.json()).toMatchObject({ revision: 0 });
}), { timeout: 5000 });

test("live preview refuses inherited HTTPS before publishing a handle", () => withPreview(async (root, spawn) => {
    await mkdir(join(root, "dist"));
    await writeFile(join(root, "dist", "index.html"), html);
    await writeFile(join(root, "vite.config.mjs"), `export default { server: { https: {} } };`);
    const handle = join(root, "handle.json");
    await failed(spawn(handle), "requires plain loopback HTTP");
    expect(await Bun.file(handle).exists()).toBe(false);
}), { timeout: 5000 });
