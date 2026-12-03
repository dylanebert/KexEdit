import { request } from "node:http";
import { validateRide } from "./document";
import type { LiveEdit, LiveSnapshot } from "./live-document";

type Mutation = (LiveEdit | { kind: "undo" }) & { revision: number };

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isRevision(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

async function readHandle(path: string) {
    let handle: unknown;
    try {
        handle = JSON.parse(await Bun.file(path).text());
    } catch {
        throw new Error("live handle: cannot read a JSON handle");
    }
    if (record(handle) && typeof handle.origin === "string" && typeof handle.token === "string") {
        // Match the literal authority the host publishes, before URL normalization.
        const port = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/.exec(handle.origin)?.[1];
        if (port && Number(port) <= 65535 && /^[A-Za-z0-9_-]{43}$/.test(handle.token)) {
            return { port: Number(port), token: handle.token };
        }
    }
    throw new Error("live handle: expected a loopback HTTP origin with port and a session token");
}

function unknownOutcome() {
    return new Error("live edit: mutation outcome unknown; read a fresh live snapshot before another edit");
}

async function exchange(path: string, edit?: Mutation) {
    const { port, token } = await readHandle(path);
    const body = edit && JSON.stringify(edit);
    // One direct request: no proxy, redirect handling, pooled socket or retry.
    return new Promise<{ code: number | undefined; value: unknown }>((resolve, reject) => {
        const fail = () => reject(edit ? unknownOutcome() : new Error("live request failed"));
        const req = request({ hostname: "127.0.0.1", port, agent: false,
            path: `/__kexedit/live/${edit ? "edit" : "snapshot"}`, method: edit ? "POST" : "GET",
            headers: { Authorization: `Bearer ${token}`, ...(body && {
                "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body),
            }) },
        }, res => {
            const code = res.statusCode;
            if (code !== 200 && (!edit || (code !== 400 && code !== 409))) {
                reject(edit ? unknownOutcome() : new Error(code === 401
                    ? "live handle: session not authorized" : `live request: HTTP ${code}`));
                res.destroy();
                return;
            }
            res.setEncoding("utf8");
            let text = "";
            res.on("data", chunk => { text += chunk; });
            res.on("error", fail);
            res.on("aborted", fail);
            res.on("end", () => {
                try {
                    resolve({ code, value: JSON.parse(text) });
                } catch {
                    reject(edit ? unknownOutcome() : new Error("live response: expected JSON"));
                }
            });
        });
        const timer = setTimeout(() => req.destroy(new Error("timeout")), 5000);
        req.once("close", () => clearTimeout(timer));
        req.on("error", fail);
        req.end(body);
    });
}

export async function liveSnapshot(handle: string): Promise<LiveSnapshot> {
    const { value } = await exchange(handle);
    if (record(value) && isRevision(value.revision)) {
        try {
            return { revision: value.revision, document: validateRide(value.document) };
        } catch { /* Do not echo untrusted response contents. */ }
    }
    throw new Error("live response: invalid snapshot");
}

export async function liveMutation(handle: string, edit: Mutation) {
    const { code, value } = await exchange(handle, edit);
    if (record(value) && isRevision(value.revision)) {
        const { status, revision } = value;
        const sameRevision = revision === edit.revision;
        if (code === 200 && ((status === "committed" && revision === edit.revision + 1) ||
            (sameRevision && status === (edit.kind === "undo" ? "empty" : "unchanged")))) {
            return { status, revision };
        }
        if ((code === 409 && ((!sameRevision && status === "stale") || (sameRevision && status === "busy"))) ||
            (code === 400 && sameRevision && status === "invalid")) {
            throw new Error(`live edit: ${status} (current revision ${revision})`);
        }
    }
    throw unknownOutcome();
}
