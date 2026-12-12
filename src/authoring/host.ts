import { lstatSync } from "node:fs";
import { lstat, mkdir, readFile, realpath, rmdir } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { openSavedRide } from "./document";
import { failure, message, mutates, type Result, rideSession } from "./verbs";

/** Exclude other host and direct writers while this owner can commit changes. */
export async function withRideWriter<T>(ride: string, run: (file: string) => Promise<T>): Promise<T> {
    const file = await realpath(ride);
    const lock = `${file}.kexedit-lock`;
    await mkdir(lock, { mode: 0o700 });
    try {
        return await run(file);
    } finally {
        await rmdir(lock);
    }
}

/** One JSON request per connection, framed by EOF. A full request survives disconnect. */
export async function hostRide(ride: string, target: string, view?: { noOpen: boolean; offsetMeters: number }) {
    const existing = await lstat(target).catch(error => {
        if (error.code !== "ENOENT") throw error;
    });
    if (existing) throw new Error(`target already exists: ${target}`);
    let stopClient: Socket | undefined;
    await withRideWriter(ride, async file => {
        const document = openSavedRide(await readFile(file, "utf8"));
        if (document.version !== 5 && document.version !== 6) throw new Error("host requires a version 5 or 6 ride");
        const run = rideSession(file, document, view?.offsetMeters);
        let queue = Promise.resolve();
        let stopping = false;
        const sockets = new Set<Socket>();
        let stopped!: () => void;
        const shutdown = new Promise<void>(resolve => { stopped = resolve; });
        const server = createServer({ allowHalfOpen: true }, socket => {
            sockets.add(socket);
            socket.on("close", () => { sockets.delete(socket); });
            socket.on("error", () => socket.destroy());
            if (stopping) { socket.destroy(); return; }
            socket.setEncoding("utf8");
            let request = "";
            socket.on("data", chunk => { request += chunk; });
            socket.on("end", () => {
                if (stopping) return;
                queue = queue.then(async () => {
                    if (stopping) return;
                    let result: Result;
                    try {
                        const words: unknown = JSON.parse(request);
                        if (!Array.isArray(words) || !words.length || !words.every(word => typeof word === "string")) {
                            throw new Error("invalid host request");
                        }
                        const [verb, ...args] = words as string[];
                        if (verb === "stop" && args.length === 0) {
                            stopping = true;
                            stopClient = socket;
                            server.close();
                            await Promise.all([...sockets].filter(peer => peer !== socket).map(peer => {
                                const closed = new Promise<void>(resolve => { peer.once("close", resolve); });
                                if (!peer.writableEnded) peer.end(JSON.stringify(failure("host is stopping")));
                                peer.destroySoon();
                                return closed;
                            }));
                            stopped();
                            return;
                        }
                        if (verb === "undo" && args.length) throw new Error("host undo takes no inverse argument");
                        result = await run(verb, args);
                    } catch (error) {
                        result = failure(error);
                    }
                    socket.end(JSON.stringify(result));
                });
            });
        });
        let closeView: (() => Promise<void>) | undefined;
        try {
            // Apply the mask at bind, not with a later chmod that leaves a public window.
            const mask = process.umask(0o177);
            try {
                await new Promise<void>((resolve, reject) => {
                    server.once("error", reject);
                    server.listen(target, () => {
                        server.off("error", reject);
                        try {
                            const endpoint = lstatSync(target);
                            if (!endpoint.isSocket() || (endpoint.mode & 0o777) !== 0o600 || endpoint.uid !== process.geteuid?.()) {
                                throw new Error(`target is not an owner-only socket: ${target}`);
                            }
                            resolve();
                        } catch (error) {
                            stopping = true;
                            server.close();
                            for (const socket of sockets) socket.destroy();
                            reject(error);
                        }
                    });
                });
            } finally {
                process.umask(mask);
            }
            if (view) {
                const { serveHostView } = await import("./host-view");
                closeView = await serveHostView(async () => {
                    const result = await run("get", []);
                    if ("stdout" in result) return result.stdout;
                    throw new Error(result.error);
                }, view);
            }
            console.error(`host listening: ${target}`);
            await shutdown;
        } finally {
            // Keep the stop connection open until the listener and writer ownership are released.
            if (!stopping) {
                stopping = true;
                server.close();
                for (const socket of sockets) socket.destroy();
                await queue;
            }
            await closeView?.();
        }
    }).catch(error => {
        stopClient?.end(JSON.stringify(failure(error)));
        throw error;
    });
    stopClient?.end(JSON.stringify({ stdout: "" }));
}

export async function requestRide(target: string, verb: string, args: string[]): Promise<Result> {
    let sent = false;
    try {
        return await new Promise<Result>((resolve, reject) => {
            const socket = createConnection(target);
            socket.setEncoding("utf8");
            let response = "";
            socket.on("connect", () => {
                sent = true;
                socket.end(JSON.stringify([verb, ...args]));
            });
            socket.on("data", chunk => { response += chunk; });
            socket.on("error", reject);
            socket.on("close", () => {
                try {
                    const result = JSON.parse(response);
                    if (typeof result?.stdout !== "string" &&
                        !((result?.code === 1 || result?.code === 2) && typeof result.error === "string")) {
                        throw new Error("invalid host response");
                    }
                    resolve(result);
                } catch {
                    reject(new Error("lost host response"));
                }
            });
        });
    } catch (error) {
        if (sent && mutates(verb)) throw new Error(`outcome_unknown: ${message(error)}; read the ride before editing again`);
        throw error;
    }
}
