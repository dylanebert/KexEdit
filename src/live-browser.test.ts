import { afterEach, expect, mock, test } from "bun:test";
import document from "./authoring/straight.ride.json";
import { followLiveRide, liveBearer, liveFrames, mutateLiveRide, type BrowserMutation, type LiveConnection } from "./live-browser";

const origin = "http://127.0.0.1:43210";
const token = "a".repeat(43);
const bytes = new TextEncoder();
const event = (revision: unknown) => `data: ${JSON.stringify({ revision, document })}\n\n`;
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });
function installFetch(fn: (path: string, init: RequestInit) => Promise<Response>) {
    const fetch = mock(fn);
    globalThis.fetch = fetch as unknown as typeof globalThis.fetch;
    return fetch;
}
function feed(start: UnderlyingDefaultSource<Uint8Array>["start"]) {
    return new Response(new ReadableStream({ start }), { headers: { "Content-Type": "text/event-stream" } });
}

async function waitFor(condition: () => boolean) {
    const end = Date.now() + 1500;
    while (!condition() && Date.now() < end) await Bun.sleep(5);
    expect(condition()).toBe(true);
}

test("browser edits send the captured revision once and require a recognized receipt", async () => {
    const edit: BrowserMutation = { kind: "set-key", revision: 4, span: 0, property: "normal",
        key: { tick: 0, value: -1, ease: "hold" } };
    for (const [code, status, revision, recognized] of [
        [200, "committed", 5, true], [409, "stale", 8, true], [400, "invalid", 4, true],
        [200, "committed", 4, false], [200, "empty", 4, false], [500, "committed", 5, false],
    ] as const) {
        const fetch = installFetch(async () => Response.json({ status, revision }, { status: code }));
        expect(await mutateLiveRide(token, edit, new AbortController().signal)).toEqual(recognized ? { status, revision } : undefined);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(fetch.mock.calls[0]).toMatchObject(["/__kexedit/live/edit", {
            method: "POST", mode: "same-origin", credentials: "omit", redirect: "error",
            headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(edit),
        }]);
    }
    const lost = installFetch(async () => { throw new TypeError("network error"); });
    expect(await mutateLiveRide(token, { kind: "undo", revision: 5 }, new AbortController().signal)).toBeUndefined();
    expect(lost).toHaveBeenCalledTimes(1);
});

test("handles must name the exact published loopback origin", () => {
    const handle = JSON.stringify({ origin, token });
    expect(liveBearer(handle, origin)).toBe(token);
    for (const bad of ["null", "{", JSON.stringify({ origin, token: `${token}\n` })]) {
        expect(liveBearer(bad, origin)).toBeUndefined();
    }
    for (const wrong of [origin + "/", origin.replace("43210", "43211"), origin.replace("127.0.0.1", "localhost"),
        "https://127.0.0.1:43210", "http://127.0.0.1:043210", "http://127.0.0.1:65536", "http://127.0.0.1"]) {
        expect(liveBearer(handle, wrong)).toBeUndefined();
        expect(liveBearer(JSON.stringify({ origin: wrong, token }), origin)).toBeUndefined();
    }
    for (const invalid of ["http://localhost:43210", "https://127.0.0.1:43210", "http://127.0.0.1:65536"]) {
        expect(liveBearer(JSON.stringify({ origin: invalid, token }), invalid)).toBeUndefined();
    }
});

test("host frames survive split UTF-8 and delimiters; incomplete events are not emitted", async () => {
    const response = feed(stream => {
        for (const byte of bytes.encode('data: "café"\n\ndata: 2\n\ndata: 3\n')) stream.enqueue(Uint8Array.of(byte));
        stream.close();
    });
    expect(await Array.fromAsync(liveFrames(response.body!.getReader()))).toEqual(['"café"', "2"]);
});

test("reconnect resumes from current snapshots, retaining the last revision until newer projection", async () => {
    let drop!: () => void;
    const fetch = installFetch(async () => fetch.mock.calls.length === 1 ? feed(stream => {
        stream.enqueue(bytes.encode(event(4) + event(4) + event(3)));
        drop = () => stream.error(new Error());
    }) : feed(stream => stream.enqueue(bytes.encode(event(3) + event(4) + event(7)))));
    const revisions: number[] = [];
    let state: LiveConnection | undefined;
    const stop = followLiveRide(token, ({ revision }) => revisions.push(revision), value => { state = value; });
    try {
        await waitFor(() => state === "connected");
        expect(revisions).toEqual([4]);
        const [path, init] = fetch.mock.calls[0]!;
        expect(path).toBe("/__kexedit/live/events");
        expect(init).toMatchObject({ mode: "same-origin", credentials: "omit", redirect: "error", cache: "no-store",
            referrerPolicy: "no-referrer", headers: { Authorization: `Bearer ${token}` } });
        drop();
        await waitFor(() => state === "disconnected");
        expect(revisions).toEqual([4]);
        await waitFor(() => revisions.length === 2);
        expect(revisions).toEqual([4, 7]);
        expect(state).toBe("connected");
        stop();
        expect(init.signal?.aborted).toBe(true);
    } finally { stop(); }
}, 2000);

test("authorization failure and invalid snapshots or projection are terminal", async () => {
    for (const [response, terminal, projections] of [
        [new Response(null, { status: 401 }), "unauthorized", 0],
        [feed(s => s.enqueue(bytes.encode(event("2")))), "invalid-feed", 0],
        [feed(s => s.enqueue(bytes.encode('data: {"revision":2,"document":null}\n\n'))), "invalid-feed", 0],
        [feed(s => s.enqueue(bytes.encode(event(2)))), "invalid-feed", 1],
    ] as const) {
        const fetch = installFetch(async () => response);
        let calls = 0;
        let state: LiveConnection | undefined;
        const stop = followLiveRide(token, () => { ++calls; throw new Error(); }, value => { state = value; });
        try {
            await waitFor(() => state === terminal);
            expect(calls).toBe(projections);
            expect(fetch.mock.calls[0]![1].signal?.aborted).toBe(true);
        } finally { stop(); }
    }
});

test("teardown cancels an open reader and retry timer and fences a late response", async () => {
    const states: LiveConnection[] = [];
    const apply = mock(() => {});
    let respond!: (value: Response) => void;
    const delayed = installFetch(() => new Promise(resolve => { respond = resolve; }));
    const pending = followLiveRide(token, apply, state => states.push(state));
    pending();
    respond(feed(s => s.enqueue(bytes.encode(event(2)))));
    const cancelled = mock(() => {});
    installFetch(async () => new Response(new ReadableStream({ cancel: cancelled }),
        { headers: { "Content-Type": "text/event-stream" } }));
    const stream = followLiveRide(token, apply, state => states.push(state));
    await Bun.sleep(0);
    stream();
    await waitFor(() => cancelled.mock.calls.length === 1);
    const retry = installFetch(async () => { throw new Error(); });
    const backingOff = followLiveRide(token, apply, state => states.push(state));
    await waitFor(() => states.at(-1) === "disconnected");
    backingOff();
    await Bun.sleep(300);
    expect(delayed).toHaveBeenCalledTimes(1);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(apply).not.toHaveBeenCalled();
    expect(states).toEqual(["connecting", "connecting", "connecting", "disconnected"]);
}, 2000);
