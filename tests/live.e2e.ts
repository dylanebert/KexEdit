import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import type { LiveSnapshot } from "../src/authoring/live-document";

// The file and Authorization header must never enter a recorded browser artifact.
test.use({ trace: "off", video: "off", screenshot: "off" });

const cli = "src/authoring/cli.ts";
const events = "/__kexedit/live/events";
const fixture = "src/authoring/straight.ride.json";

function edit(...args: string[]) {
    return promisify(execFile)("bun", [cli, "live", ...args]);
}

async function readLive(handle: string, verb: "snapshot" | "solve") {
    return JSON.parse((await edit(verb, handle)).stdout);
}

async function withSession(use: (origin: string, handle: string, stop: () => Promise<void>) => Promise<void>) {
    const dir = await mkdtemp(join(tmpdir(), "kexedit-browser-"));
    const handle = join(dir, "session.json");
    const host = spawn("bun", [cli, "live", "serve", fixture, "--handle", handle],
        { stdio: "ignore" });
    const exited = once(host, "exit");
    try {
        let origin: string | undefined;
        await expect.poll(async () => {
            try { ({ origin } = JSON.parse(await readFile(handle, "utf8"))); } catch { /* Still starting. */ }
            return Boolean(origin);
        }).toBe(true);
        await use(origin!, handle, async () => { host.kill("SIGTERM"); await exited; });
    } finally {
        host.kill("SIGTERM");
        await exited;
        await rm(dir, { recursive: true, force: true });
    }
}

async function openStepped(page: Page, origin: string, handle: string) {
    await page.goto(`${origin}/?live&stepped`);
    await page.getByLabel("Session handle").setInputFiles(handle);
    const normal = page.getByLabel(/Normal force \(g\).*tick 0/);
    await expect(normal).toBeEnabled();
    return {
        normal,
        apply: page.getByRole("button", { name: "Apply", exact: true }),
        undo: page.getByRole("button", { name: "Undo", exact: true }),
        revision: page.locator('[data-region="context"] small'),
    };
}

async function inspectAtEnd(page: Page) {
    await page.keyboard.press("End");
    return page.evaluate(async () => {
        const subject = window.kexeditSubject!;
        await subject.step(0);
        return subject.inspectRide();
    });
}

test("attended live edit and cross-client undo retain the committed prefix and mounted scene", ({ page }) =>
    withSession(async (origin, handle) => {
        const saved = await readFile(fixture, "utf8");
        const { normal, apply, undo, revision } = await openStepped(page, origin, handle);
        const canvas = (await page.locator("canvas").elementHandle())!;
        const app = await page.evaluateHandle(() => window.kexeditSubject!.app);
        const deadTail = page.locator('[data-region="dead-tail"]');
        const ruler = page.getByRole("slider", { name: "Timeline playhead" });
        const normalKeys = async (rev: number) => {
            const snapshot: LiveSnapshot = await readLive(handle, "snapshot");
            expect(snapshot.revision).toBe(rev);
            expect(snapshot.document.spans[0]!.end).toBe(100);
            return snapshot.document.spans[0]!.normal.map(({ tick, value }) => [tick, value]);
        };
        const solve = async (revision: number, endTick: number, distance: number) => {
            const result = await readLive(handle, "solve");
            expect(result).toMatchObject({ revision, length: 100, endTick,
                endReason: endTick === 100 ? "complete" : "unsatisfiable" });
            expect(result.endpoint.position[2]).toBeCloseTo(-distance, 5);
        };

        await normal.fill("-1"); // Pin the draft to revision 0 before another author writes.
        await edit("key", "set", handle, "--rev", "0", "0", "normal", "25", "-1", "hold");
        await expect(revision).toHaveText("Revision 1 · editing revision 0");
        await apply.click();
        await expect(page.getByText("Ride changed. Edit not applied; review the current value.")).toBeVisible();
        await expect(normal).toHaveValue("1");
        expect(await normalKeys(1)).toEqual([[0, 1], [25, -1]]);
        await solve(1, 25, 1.5);
        const prefix = await inspectAtEnd(page);
        expect(prefix).toMatchObject({ endTick: 25, length: 100, held: true });
        expect(prefix.trainZ).toBeCloseTo(-1.5, 5);
        expect(prefix.segments).toBeGreaterThan(0);
        await expect(deadTail).toBeVisible();
        await expect(ruler).toHaveAttribute("aria-valuemax", "100");

        await normal.fill("-1");
        await apply.click();
        await expect(revision).toHaveText("Revision 2");
        expect(await normalKeys(2)).toEqual([[0, -1], [25, -1]]);
        await solve(2, 0, 0);
        expect(await inspectAtEnd(page)).toMatchObject({ endReason: "unsatisfiable", endTick: 0,
            length: 100, segments: 0, trainZ: 0, held: true });
        await expect(deadTail).toBeVisible();

        await edit("undo", handle, "--rev", "2");
        await expect(revision).toHaveText("Revision 3");
        expect(await normalKeys(3)).toEqual([[0, 1], [25, -1]]);
        expect(await inspectAtEnd(page)).toEqual(prefix);
        await undo.click();
        await expect(revision).toHaveText("Revision 4");
        expect((await readLive(handle, "snapshot")).document).toEqual(JSON.parse(saved));
        await solve(4, 100, 6);
        const restored = await inspectAtEnd(page);
        expect(restored).toMatchObject({ endReason: "complete", endTick: 100, held: false });
        expect(restored.trainZ).toBeCloseTo(-6, 5);
        expect(restored.segments).toBeGreaterThan(prefix.segments);
        await expect(deadTail).toHaveCount(0);
        expect(await canvas.evaluate(node => node === document.querySelector("canvas"))).toBe(true);
        expect(await page.evaluate(app => window.kexeditSubject!.app === app, app)).toBe(true);
        expect(await readFile(fixture, "utf8")).toBe(saved);
    }));

test("browser-only authoring recovers a lost receipt by reading before shared Undo", ({ page }) =>
    withSession(async (origin, handle) => {
        const saved = await readFile(fixture, "utf8");
        await page.addInitScript(events => {
            const original = window.fetch.bind(window);
            let posts = 0;
            const send = new Promise<void>(resolve => window.addEventListener("test-send", () => resolve(), { once: true }));
            const refreshed = new Promise<void>(resolve => window.addEventListener("test-refresh", () => resolve(), { once: true }));
            window.fetch = async (path, init) => {
                if (path === events && posts > 0) await refreshed;
                if (path === "/__kexedit/live/edit") {
                    document.documentElement.dataset.posts = String(++posts);
                    await send;
                    const response = await original(path, init);
                    if (posts === 1) {
                        await response.text(); // The real host has committed; lose only the acknowledgement.
                        throw new TypeError("Lost response");
                    }
                    return response;
                }
                return original(path, init);
            };
        }, events);
        const { normal, apply, undo, revision } = await openStepped(page, origin, handle);
        await normal.fill("-1");
        await apply.click();
        await expect(page.locator("html")).toHaveAttribute("data-posts", "1");
        await expect(undo).toBeDisabled();
        await expect(revision).toHaveText("Revision 0");
        expect(await inspectAtEnd(page)).toMatchObject({ endTick: 100, endReason: "complete" });
        await page.evaluate(() => window.dispatchEvent(new Event("test-send")));
        await expect(page.getByText(/Edit outcome unknown/)).toBeVisible();
        await expect(normal).toBeDisabled();
        await expect(apply).toBeDisabled();
        await expect(undo).toBeDisabled();
        await expect(page.locator("html")).toHaveAttribute("data-posts", "1");
        const committed: LiveSnapshot = await readLive(handle, "snapshot");
        expect(committed.revision).toBe(1);
        expect(committed.document.spans[0]!.normal).toEqual([{ tick: 0, value: -1, ease: "hold" }]);
        await page.evaluate(() => window.dispatchEvent(new Event("test-refresh")));
        await expect(undo).toBeEnabled();
        await expect(revision).toHaveText("Revision 1");
        await expect(normal).toHaveValue("-1");
        expect(await inspectAtEnd(page)).toMatchObject({ endTick: 0, segments: 0 });
        await undo.click();
        await expect(revision).toHaveText("Revision 2");
        await expect(page.locator("html")).toHaveAttribute("data-posts", "2");
        expect(await readLive(handle, "snapshot")).toEqual({ revision: 2, document: JSON.parse(saved) });
        expect((await inspectAtEnd(page)).trainZ).toBeCloseTo(-6, 5);
        expect(await readFile(fixture, "utf8")).toBe(saved);
    }));

test("built live editor follows CLI refusals, catches up after a broken stream, and retains its frame on shutdown", ({ page }) =>
    withSession(async (origin, handle, stop) => {
        const refuse = (rev: string, tick: string) => edit("key", "set", handle, "--rev", rev, "0", "normal", tick, "-1", "hold");
        await refuse("0", "25");

        let wrongRequests = 0;
        const count = () => { ++wrongRequests; };
        page.on("request", count);
        await page.goto("/?live");
        await expect(page.getByLabel("Session handle")).toBeVisible();
        wrongRequests = 0;
        await page.getByLabel("Session handle").setInputFiles(handle);
        await expect(page.getByText("Choose the handle created by live serve for this address.", { exact: true })).toBeVisible();
        expect(wrongRequests).toBe(0);
        await expect(page.locator("canvas")).toHaveCount(0);
        page.off("request", count);

        // Interrupt the real browser fetch without replacing the server or its response bytes.
        // Keep retries offline until the CLI has moved the session past the displayed revision.
        await page.addInitScript(path => {
            const original = window.fetch.bind(window);
            let blocked = false;
            let transport: AbortController | undefined;
            window.addEventListener("test-live-offline", () => { blocked = true; transport?.abort(); });
            window.addEventListener("test-live-online", () => { blocked = false; });
            window.fetch = (input, init) => {
                if (input !== path) return original(input, init);
                if (blocked) return Promise.reject(new TypeError("Offline"));
                transport = new AbortController();
                const signal = init?.signal ? AbortSignal.any([init.signal, transport.signal]) : transport.signal;
                return original(input, { ...init, signal });
            };
        }, events);

        await page.goto(`${origin}/?live`);
        await page.getByLabel("Session handle").setInputFiles(handle);
        const status = page.locator('[data-region="status"]');
        const deadTail = page.locator('[data-region="dead-tail"]');
        const end = page.locator('[data-region="end-mark"]');
        const ruler = page.getByRole("slider", { name: "Timeline playhead" });
        await expect(status).toHaveText("Live session connected.");
        await expect(deadTail).toBeVisible();
        await expect(ruler).toHaveAttribute("aria-valuemax", "100");
        const firstEnd = await end.evaluate(element => parseFloat((element as HTMLElement).style.left));
        const canvas = (await page.locator("canvas").elementHandle())!;

        await edit("undo", handle, "--rev", "1");
        await expect(deadTail).toHaveCount(0);
        await refuse("2", "50");
        await expect(deadTail).toBeVisible();
        const laterEnd = await end.evaluate(element => parseFloat((element as HTMLElement).style.left));
        expect(laterEnd).toBeGreaterThan(firstEnd);
        await page.evaluate(() => window.dispatchEvent(new Event("test-live-offline")));
        await expect(status).toContainText("disconnected");
        await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
        await edit("undo", handle, "--rev", "3");
        await expect(deadTail).toBeVisible();
        await page.evaluate(() => window.dispatchEvent(new Event("test-live-online")));
        await expect(status).toHaveText("Live session connected.");
        await expect(deadTail).toHaveCount(0);
        expect(await canvas.evaluate(node => node === document.querySelector("canvas"))).toBe(true);

        await stop();
        await expect(status).toContainText("disconnected");
        expect(await canvas.evaluate(node => node === document.querySelector("canvas"))).toBe(true);
        await expect(ruler).toHaveAttribute("aria-valuemax", "100");
        await expect(deadTail).toHaveCount(0);
    }));

test("loss of the mounted renderer's device ends live presentation without stopping the host", ({ page }) => withSession(async (origin, handle) => {
    await page.addInitScript(eventsPath => {
        const requestDevice = GPUAdapter.prototype.requestDevice;
        let device: GPUDevice | undefined;
        GPUAdapter.prototype.requestDevice = async function (descriptor) {
            return (device = await requestDevice.call(this, descriptor));
        };
        window.addEventListener("test-destroy-device", () => device!.destroy(), { once: true });
        const fetch = window.fetch.bind(window);
        window.fetch = (input, init) => {
            if (input === eventsPath) init?.signal?.addEventListener("abort", () => {
                document.documentElement.dataset.testStreamAborted = "true";
            });
            return fetch(input, init);
        };
    }, events);
    await page.goto(`${origin}/?live`);
    await page.getByLabel("Session handle").setInputFiles(handle);
    const status = page.locator('[data-region="status"]');
    await expect(status).toHaveText("Live session connected.");
    await expect(page.getByRole("slider", { name: "Timeline playhead" })).toHaveAttribute("aria-valuemax", "100");
    await page.evaluate(() => window.dispatchEvent(new Event("test-destroy-device")));
    const failure = page.getByRole("status").filter({ hasText: "Live view stopped." });
    await expect(failure).toBeVisible();
    await expect(page.getByRole("button", { name: "Reload page" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-test-stream-aborted", "true");
    await edit("key", "set", handle, "--rev", "0", "0", "normal", "25", "-1", "hold");
    await expect(failure).toBeVisible();
    await expect(status).toBeEmpty();
    await expect(page.getByRole("button", { name: "Undo", includeHidden: true })).toBeDisabled();
    await expect(page.getByRole("slider", { name: "Timeline playhead" })).toHaveCount(0);
}));
