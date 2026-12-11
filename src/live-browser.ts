import { type Parameter, type RideDocument, type RideKey, validateRide } from "./authoring/document";

// Kept for the legacy editor client until the host view replaces it.
export interface LiveSnapshot {
    revision: number;
    document: RideDocument;
}

export type BrowserMutation = (
    { kind: "set-key"; span: number; property: Parameter; key: RideKey } | { kind: "undo" }
) & { revision: number };

function liveRequest(path: "events" | "edit", bearer: string, init: RequestInit) {
    return fetch(`/__kexedit/live/${path}`, {
        ...init, headers: { ...init.headers, Authorization: `Bearer ${bearer}` },
        mode: "same-origin", credentials: "omit", redirect: "error",
        cache: "no-store", referrerPolicy: "no-referrer",
    });
}

type MutationReceipt = {
    status: "committed" | "unchanged" | "empty" | "stale" | "busy" | "invalid";
    revision: number;
};

/** Submit once. A missing or unrecognized receipt requires a fresh authoritative read. */
export async function mutateLiveRide(bearer: string, edit: BrowserMutation,
    signal: AbortSignal): Promise<MutationReceipt | undefined> {
    try {
        const response = await liveRequest("edit", bearer, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(edit),
            signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        });
        const { revision, status } = await response.json();
        if (!Number.isSafeInteger(revision) || revision < 0) return;
        const same = revision === edit.revision;
        if (response.status === 200 && ((status === "committed" && revision === edit.revision + 1) ||
            (same && status === (edit.kind === "undo" ? "empty" : "unchanged")))) return { status, revision };
        if (response.status === 409 && ((status === "stale" && revision > edit.revision) ||
            (status === "busy" && same))) return { status, revision };
        if (response.status === 400 && status === "invalid" && same) return { status, revision };
    } catch { /* Outcome unknown. Do not retry or report untrusted response contents. */ }
}

export type LiveConnection = "connecting" | "connected" | "disconnected" | "unauthorized" | "invalid-feed";

/** Return a bearer only for the literal loopback origin published by the host. */
export function liveBearer(text: string, pageOrigin: string): string | undefined {
    try {
        const { origin, token } = JSON.parse(text);
        if (typeof origin !== "string" || origin !== pageOrigin) return;
        const port = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/.exec(origin)?.[1];
        if (port && Number(port) <= 65535 && typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token)) {
            return token;
        }
    } catch { /* Never report untrusted file contents. */ }
}

/** Decode the host's LF-terminated, single-data-line SSE snapshots across arbitrary chunks. */
export async function* liveFrames(reader: ReadableStreamDefaultReader<Uint8Array>): AsyncGenerator<string> {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let pending = "";
    for (;;) {
        const { value, done } = await reader.read();
        if (done) return; // A partial event at disconnect was never published.
        try {
            pending += decoder.decode(value, { stream: true });
        } catch {
            throw new InvalidFeed();
        }
        let start = 0;
        for (let end; (end = pending.indexOf("\n\n", start)) !== -1; start = end + 2) {
            if (!pending.startsWith("data: ", start)) throw new InvalidFeed();
            yield pending.slice(start + 6, end);
        }
        pending = pending.slice(start);
    }
}

class InvalidFeed extends Error {}

function snapshot(text: string): LiveSnapshot {
    try {
        const { revision, document } = JSON.parse(text);
        if (Number.isSafeInteger(revision) && revision >= 0) return { revision, document: validateRide(document) };
    } catch { /* Never report untrusted response contents. */ }
    throw new InvalidFeed();
}

/** Follow full snapshots. Reconnection has no cursor: the host sends its current revision first. */
export function followLiveRide(bearer: string, apply: (frame: LiveSnapshot) => void,
    status: (value: LiveConnection) => void): () => void {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let activeReader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let revision = -1;
    const minimumDelay = 250;
    let delay = minimumDelay;
    function stop() {
        controller.abort();
        clearTimeout(timer);
        void activeReader?.cancel().catch(() => {});
        bearer = "";
    }
    async function connect() {
        let reader: typeof activeReader;
        try {
            const response = await liveRequest("events", bearer, { signal });
            if (signal.aborted || !response.ok || response.headers.get("Content-Type") !== "text/event-stream") {
                void response.body?.cancel().catch(() => {});
                if (signal.aborted) return;
                if (response.status === 401 || response.status === 403) {
                    stop();
                    status("unauthorized");
                    return;
                }
                if (response.status >= 500) throw new Error();
                throw new InvalidFeed();
            }
            if (!response.body) throw new InvalidFeed();
            activeReader = reader = response.body.getReader();
            for await (const text of liveFrames(reader)) {
                if (signal.aborted) return;
                const frame = snapshot(text);
                if (frame.revision < revision) continue;
                if (frame.revision > revision) {
                    try { apply(frame); } catch { throw new InvalidFeed(); }
                    revision = frame.revision;
                }
                if (signal.aborted) return;
                delay = minimumDelay;
                status("connected");
            }
        } catch (error) {
            if (signal.aborted) return;
            if (error instanceof InvalidFeed) {
                stop();
                status("invalid-feed");
                return;
            }
        } finally {
            if (reader) {
                void reader.cancel().catch(() => {});
                reader.releaseLock();
                activeReader = undefined;
            }
        }
        if (signal.aborted) return;
        timer = setTimeout(() => { if (!signal.aborted) void connect(); }, delay);
        delay = Math.min(delay * 2, 4000);
        status("disconnected");
    }
    status("connecting");
    void connect();
    return stop;
}
