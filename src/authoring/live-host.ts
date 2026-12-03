import { randomBytes, timingSafeEqual } from "node:crypto";
import { open, readdir, realpath, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { preview } from "vite";
import { isParameter, isTargetShape, type RideDocument } from "./document";
import { createLiveDocument, type LiveEdit, type LiveSnapshot } from "./live-document";

const prefix = "/__kexedit/live";
const bodyLimit = 4096;

function object(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function members(value: Record<string, unknown>, ...names: string[]) {
    return Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}

function index(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function finite(value: unknown): value is number {
    return typeof value === "number" && Number.isFinite(value);
}

function command(value: unknown): (LiveEdit | { kind: "undo" }) & { revision: number } | undefined {
    if (!object(value) || !index(value.revision)) return;
    const { revision, kind } = value;
    switch (kind) {
        case "undo":
            if (members(value, "revision", "kind")) return { revision, kind };
            break;
        case "set-key": {
            const { span, property, key } = value;
            if (members(value, "revision", "kind", "span", "property", "key") && index(span) &&
                typeof property === "string" && isParameter(property) && object(key) &&
                members(key, "tick", "value", "ease") && index(key.tick) && finite(key.value) &&
                (key.ease === "hold" || key.ease === "linear")) {
                return { revision, kind, span, property, key: { tick: key.tick, value: key.value, ease: key.ease } };
            }
            break;
        }
        case "set-target-destination": {
            const { start, destination } = value;
            if (members(value, "revision", "kind", "start", "destination") && index(start) && finite(destination))
                return { revision, kind, start, destination };
            break;
        }
        case "set-target-shape": {
            const { start, shape, bias } = value;
            const required = ["revision", "kind", "start", "shape"];
            if (index(start) && isTargetShape(shape) && (bias === undefined || finite(bias)) &&
                (bias === undefined ? members(value, ...required) : members(value, ...required, "bias"))) {
                return { revision, kind, start, shape, bias };
            }
        }
    }
}

function json(res: ServerResponse, status: number, body: object) {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
}

function readCommand(req: IncomingMessage, res: ServerResponse, apply: (edit: NonNullable<ReturnType<typeof command>>) => void) {
    if (req.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
        json(res, 415, { status: "invalid" });
        return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("error", () => res.destroy());
    req.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > bodyLimit) {
            req.pause();
            res.setHeader("Connection", "close");
            json(res, 413, { status: "invalid" });
        } else chunks.push(chunk);
    });
    req.on("end", () => {
        if (res.destroyed || res.writableEnded) return;
        let edit;
        try {
            edit = command(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch { /* malformed JSON */ }
        if (edit) apply(edit);
        else json(res, 400, { status: "invalid" });
    });
}

function inside(directory: string, path: string) {
    const local = relative(directory, path);
    return !isAbsolute(local) && local !== ".." && !local.startsWith(`..${sep}`);
}

/** Start one opt-in preview. The caller owns the handle and removes it when finished. */
export async function serveLiveRide(document: RideDocument, handle: string) {
    const session = createLiveDocument(document);
    const token = randomBytes(32).toString("base64url");
    const expectedBearer = Buffer.from(`Bearer ${token}`);
    const streams = new Set<ServerResponse>();
    let authority: string;
    let handlePath: string;
    const server = await preview({
        logLevel: "silent",
        preview: { host: "127.0.0.1", port: 0, strictPort: true, open: false, cors: false },
        plugins: [{
            name: "kexedit-live",
            async configurePreviewServer(server) {
                if (server.config.preview.https) throw new Error("live preview requires plain loopback HTTP");
                const { root, environments } = server.config;
                const dist = await realpath(resolve(root, environments.client.build.outDir)).catch(() => null);
                if (!dist || !await stat(resolve(dist, "index.html")).then(file => file.isFile(), () => false)) {
                    throw new Error("live preview requires an existing build (bun run build)");
                }
                // Preview follows symlinks; do not let the build alias an external handle.
                if ((await readdir(dist, { recursive: true, withFileTypes: true })).some(entry => entry.isSymbolicLink())) {
                    throw new Error("live preview build must not contain symlinks");
                }
                const path = resolve(handle);
                handlePath = resolve(await realpath(dirname(path)), basename(path));
                if (inside(dist, handlePath)) throw new Error("live handle must be outside the preview build");
                server.middlewares.use((req, res, next) => {
                    const path = req.url?.split("?", 1)[0];
                    if (path !== prefix && !path?.startsWith(`${prefix}/`)) return next();
                    const { host, origin, authorization } = req.headers;
                    const guards = new Set<string>();
                    for (let i = 0; i < req.rawHeaders.length; i += 2) {
                        const name = req.rawHeaders[i].toLowerCase();
                        if (name !== "host" && name !== "origin" && name !== "authorization") continue;
                        if (guards.has(name)) return json(res, 403, { status: "forbidden" });
                        guards.add(name);
                    }
                    if (!authority || host !== authority || (origin !== undefined && origin !== `http://${authority}`)) {
                        return json(res, 403, { status: "forbidden" });
                    }
                    const bearer = Buffer.from(authorization ?? "");
                    if (bearer.length !== expectedBearer.length || !timingSafeEqual(bearer, expectedBearer)) {
                        return json(res, 401, { status: "unauthorized" });
                    }
                    if (req.method === "GET" && req.url === `${prefix}/snapshot`) {
                        return json(res, 200, session.snapshot());
                    }
                    if (req.method === "POST" && req.url === `${prefix}/edit`) {
                        return readCommand(req, res, edit => {
                            const result = edit.kind === "undo" ? session.undo(edit.revision) : session.edit(edit.revision, edit);
                            const { status, revision } = result;
                            json(res, status === "stale" || status === "busy" ? 409 : status === "invalid" ? 400 : 200,
                                { status, revision });
                        });
                    }
                    if (req.method === "GET" && req.url === `${prefix}/events`) {
                        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
                        let blocked = false;
                        res.on("drain", () => { blocked = false; });
                        const send = (snapshot: LiveSnapshot) => {
                            // Do not queue behind a blocked frame. Reconnect reads current state.
                            if (blocked) res.destroy();
                            else blocked = !res.write(`data: ${JSON.stringify(snapshot)}\n\n`);
                        };
                        streams.add(res);
                        const unsubscribe = session.subscribe(send);
                        res.once("close", () => { unsubscribe(); streams.delete(res); });
                        send(session.snapshot());
                        return;
                    }
                    json(res, 404, { status: "not-found" });
                });
            },
        }],
    });
    const close = async () => {
        for (const stream of streams) stream.destroy();
        await server.close();
    };
    try {
        const address = server.httpServer.address();
        if (!address || typeof address === "string" || address.address !== "127.0.0.1") {
            throw new Error("live preview did not bind to 127.0.0.1");
        }
        const host = `127.0.0.1:${address.port}`;
        const origin = `http://${host}`;
        if (!server.resolvedUrls?.local.some(url => new URL(url).origin === origin)) {
            throw new Error("live preview requires plain loopback HTTP");
        }
        authority = host;
        const file = await open(handlePath!, "wx", 0o600);
        try {
            await file.chmod(0o600);
            await file.writeFile(`${JSON.stringify({ origin, token })}\n`);
        } finally {
            await file.close();
        }
    } catch (error) {
        await close();
        throw error;
    }
    return { close };
}
