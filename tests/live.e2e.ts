import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";

// The file and Authorization header must never enter a recorded browser artifact.
test.use({ trace: "off", video: "off", screenshot: "off" });

const cli = "src/authoring/cli.ts";
const events = "/__kexedit/live/events";

async function edit(...args: string[]) {
    await promisify(execFile)("bun", [cli, "live", ...args]);
}

async function withSession(use: (origin: string, handle: string, stop: () => Promise<void>) => Promise<void>) {
    const dir = await mkdtemp(join(tmpdir(), "kexedit-browser-"));
    const handle = join(dir, "session.json");
    const host = spawn("bun", [cli, "live", "serve", "src/authoring/straight.ride.json", "--handle", handle],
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
    const failure = page.getByRole("status").filter({ hasText: "can no longer display the live ride" });
    await expect(failure).toBeVisible();
    await expect(page.getByRole("button", { name: "Reload page" })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-test-stream-aborted", "true");
    await edit("key", "set", handle, "--rev", "0", "0", "normal", "25", "-1", "hold");
    await expect(failure).toBeVisible();
    await expect(status).toBeEmpty();
    await expect(page.getByRole("slider", { name: "Timeline playhead" })).toHaveCount(0);
}));
