import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { expect, test } from "@playwright/test";
import { parseObserve } from "../scripts/native-inspection";

const native = process.env.KEXEDIT_HOST_VIEW_NATIVE;
const [cli, ...prefix] = native ? [native] : ["bun", "src/authoring/cli.ts"];
const words = (...args: string[]) => [...prefix, ...args];
const startView = (dir: string, ride: string, target: string, ...args: string[]) =>
    spawn(cli, words("host", ride, "--target", target, "--view", "--no-open", ...args),
        { cwd: native ? dir : undefined, stdio: ["ignore", "pipe", "inherit"] });

test.use({ headless: true, trace: "off" });

for (const isolated of [false, true]) test(`host view follows apply, undo and playback (${isolated ? "isolated" : "unisolated"})`, async ({ page, request }) => {
    if (isolated) {
        // Change only the document policy; the host still serves the actual build, session and snapshots.
        await page.route(url => url.pathname === "/view", async route => {
            const response = await route.fetch();
            await route.fulfill({ response, headers: { ...response.headers(),
                "cross-origin-opener-policy": "same-origin", "cross-origin-embedder-policy": "require-corp",
            } });
        });
    }
    const dir = await mkdtemp(join(tmpdir(), "kexedit-view-"));
    const ride = join(dir, "ride.kex");
    const target = join(dir, "ride.sock");
    const remote = (verb: string, ...args: string[]) =>
        execFileSync(cli, words(verb, "--target", target, ...args), { encoding: "utf8" });
    try {
        await copyFile("src/authoring/first-drop.kex", ride);
        const startHost = () => startView(dir, ride, target, "--offset", "-1");
        const host = startHost();
        const exited = once(host, "exit");
        const output = createInterface({ input: host.stdout });
        try {
            const { value: url } = await output[Symbol.asyncIterator]().next();
            expect(typeof url === "string" && /^http:\/\/127\.0\.0\.1:\d+\/view#[\w-]{43}$/.test(url)).toBe(true);
            const clean = new URL("/view", url).href;
            const exchangeURL = new URL("/__kexedit/session", url).href;
            const endpoint = new URL("/__kexedit/ride", url).href;
            const Origin = new URL(url).origin;
            const token = new URL(url).hash.slice(1);
            const tokenHeaders = { Authorization: `Bearer ${token}`, Origin };
            expect((await request.get(endpoint)).status()).toBe(403);
            expect((await request.post(exchangeURL, { headers: { ...tokenHeaders, Origin: "https://example.com" } })).status()).toBe(403);

            const exchange = page.waitForResponse(response => response.url() === exchangeURL);
            const navigation = await page.goto(url);
            const exchanged = await exchange;
            expect(exchanged.request().method()).toBe("POST");
            expect(exchanged.status()).toBe(200);
            expect(exchanged.headers()["cache-control"]).toBe("no-store");
            expect(page.url()).toBe(clean);
            expect(await page.evaluate(() => ({ isolated: crossOriginIsolated, shared: typeof SharedArrayBuffer })))
                .toEqual({ isolated, shared: isolated ? "function" : "undefined" });
            expect(navigation?.headers()["referrer-policy"]).toBe("no-referrer");
            const bearer = await exchanged.text();
            expect(/^[\w-]{43}$/.test(bearer) && bearer !== token).toBe(true);
            const headers = { Authorization: `Bearer ${bearer}` };
            expect((await request.post(exchangeURL, { headers: tokenHeaders })).status()).toBe(403);
            expect((await request.get(endpoint)).status()).toBe(403);
            expect((await request.get(endpoint, { headers: tokenHeaders })).status()).toBe(403);
            expect((await request.get(endpoint, { headers: { ...headers, Origin: "https://example.com" } })).status()).toBe(403);
            expect((await request.post(endpoint, { headers })).status()).toBe(405);
            const response = await request.get(endpoint, { headers });
            expect(response.headers()["cache-control"]).toBe("no-store");
            expect(await response.text()).toBe(remote("get"));
            expect(await page.evaluate(() => window.kexedit)).toBeUndefined();
            const shell = page.locator('[data-region="shell"]');
            await expect(shell).toHaveAttribute("data-ride-version", "5");
            const assertLength = async (length: string) => {
                await expect(shell).toHaveAttribute("data-ride-length", length);
                await expect(shell).toHaveAttribute("data-ride-end-tick", length);
                await expect(page.getByRole("slider", { name: "Timeline playhead" })).toHaveAttribute("aria-valuemax", length);
            };
            await assertLength("650");
            const observations = page.getByRole("button", { name: "Observed motion" });
            await observations.click();
            const normal = page.getByRole("img", { name: "Normal, observed" }).locator("path");
            // At -1 m the first covered station is tick 15, not tick 0 or a clamped reading.
            const observe = (tick: number): { offsetMeters: number; observation: { normal: number } | null } => {
                const text = remote("observe", String(tick));
                return native ? parseObserve(text) : JSON.parse(text);
            };
            expect(observe(14)).toMatchObject({ offsetMeters: -1, observation: null });
            expect(observe(15)).toMatchObject({ offsetMeters: -1, observation: { normal: expect.any(Number) } });
            await expect(normal).toHaveAttribute("d", /^M15,.*L650,[^ML]+$/);
            const points = [...(await normal.getAttribute("d"))!.matchAll(/[ML](\d+),([^ML]+)/g)]
                .map(([, tick, y]) => [Number(tick), Number(y)] as const);
            const ordinate = new Map(points);
            const min = observe(points.find(([, y]) => y === 1)![0]).observation!.normal;
            const max = observe(points.find(([, y]) => y === 0)![0]).observation!.normal;
            expect(max).toBeGreaterThan(min);
            for (const tick of [15, 325, 650]) {
                const value = observe(tick).observation!.normal;
                expect(ordinate.get(tick), `Normal plot at tick ${tick}`).toBeCloseTo((max - value) / (max - min), 8);
            }
            const canvas = (await page.locator("canvas").elementHandle())!;
            // A followed edit belongs to the host; the playhead belongs to the person watching.
            const playhead = page.getByRole("slider", { name: "Timeline playhead" });
            await playhead.focus();
            for (let i = 0; i < 3; i++) await page.keyboard.press("Shift+ArrowRight");
            await expect(playhead).toHaveAttribute("aria-valuenow", "300");
            remote("apply", '[{"p":["length"],"od":650,"oi":651}]');
            await assertLength("651");
            await expect(normal).toHaveAttribute("d", /^M15,.*L651,[^ML]+$/);
            await expect(playhead).toHaveAttribute("aria-valuenow", "300");
            remote("undo");
            await assertLength("650");
            await expect(normal).toHaveAttribute("d", /^M15,.*L650,[^ML]+$/);
            // Playback started by the person keeps running through a followed edit.
            await page.getByRole("button", { name: "Play", exact: true }).click();
            const pause = page.getByRole("button", { name: "Pause", exact: true });
            await expect(pause).toBeVisible();
            remote("apply", '[{"p":["length"],"od":650,"oi":651}]');
            await assertLength("651");
            await expect(pause).toBeVisible();
            await pause.click();
            remote("undo");
            await assertLength("650");
            // The reader accepts an edit that cannot be solved; the view names its error and keeps following.
            remote("apply", '[{"p":["transitions",0,"to"],"od":-0.2497659112738484,"oi":1e100}]');
            // Playwright's FORCE_COLOR makes Bun color stderr.
            const solved = spawnSync(cli, words("solve", "--target", target),
                { encoding: "utf8", env: { ...process.env, FORCE_COLOR: undefined, NO_COLOR: "1" } });
            expect(solved.status).toBe(2);
            const alert = page.getByRole("alert");
            await expect(alert).toContainText(solved.stderr.trim().replace(/^evaluation error: /, ""));
            await expect(alert).not.toContainText("host is running");
            // The stale ride behind the alert is not presented as current.
            await expect(shell).toHaveAttribute("aria-hidden", "true");
            await expect(shell).toHaveJSProperty("inert", true);
            remote("undo");
            remote("apply", '[{"p":["length"],"od":650,"oi":651}]');
            await assertLength("651");
            await expect(alert).toHaveCount(0);
            await expect(shell).toHaveAttribute("aria-hidden", "false");
            await expect(shell).toHaveJSProperty("inert", false);
            remote("undo");
            await assertLength("650");
            expect(await canvas.evaluate(node => node === document.querySelector("canvas"))).toBe(true);
            await page.reload();
            await assertLength("650");
            remote("apply", '[{"p":["length"],"od":650,"oi":651}]');
            await assertLength("651");
            const storage = await page.evaluate(() => Object.entries(sessionStorage));
            const other = createServer((_req, res) => res.end("another loopback port"));
            try {
                other.listen(0, "127.0.0.1");
                await once(other, "listening");
                const address = other.address();
                if (!address || typeof address === "string") throw new Error("second listener did not bind");
                const received = once(other, "request");
                const destination = `http://127.0.0.1:${address.port}/`;
                await page.evaluate(href => {
                    const link = document.createElement("a");
                    link.href = href;
                    link.click();
                }, destination);
                await page.waitForURL(destination);
                expect((await page.evaluate(() => JSON.stringify(Object.entries(sessionStorage)))).includes(bearer)).toBe(false);
                const [incoming] = await received;
                const wire = JSON.stringify([incoming.url, incoming.headers]);
                expect(wire.includes(token) || wire.includes(bearer)).toBe(false);
                expect(incoming.headers.cookie).toBeUndefined();
                expect(incoming.headers.authorization).toBeUndefined();
                expect(incoming.headers.referer).toBeUndefined();
            } finally {
                other.close();
            }
            remote("stop");
            expect((await exited)[0]).toBe(0);
            await expect(request.get(endpoint, { headers })).rejects.toThrow();

            const restarted = startHost();
            const restartedExit = once(restarted, "exit");
            const restartedOutput = createInterface({ input: restarted.stdout });
            try {
                const { value: newURL } = await restartedOutput[Symbol.asyncIterator]().next();
                const origin = new URL(newURL).origin;
                // Simulate the new host binding the old port: the tab still has its old storage.
                await page.addInitScript(({ origin, storage }) => {
                    if (location.origin === origin) {
                        for (const [key, value] of storage) sessionStorage.setItem(key, value);
                    }
                }, { origin, storage });
                const refused = page.waitForResponse(new URL("/__kexedit/ride", newURL).href);
                await page.goto(new URL("/view", newURL).href);
                expect((await refused).status()).toBe(403);
                await expect(alert).toHaveText("Cannot join the host view. Restart the host for a new URL.");
                await page.goto("about:blank");
                await page.goto(newURL);
                await assertLength("651");
                remote("stop");
                expect((await restartedExit)[0]).toBe(0);
            } finally {
                restartedOutput.close();
                restarted.kill("SIGTERM");
                await restartedExit;
            }
        } finally {
            output.close();
            host.kill("SIGTERM");
            await exited;
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("host view retries WASM loading on an unchanged ride", async ({ page }) => {
    const dir = await mkdtemp(join(tmpdir(), "kexedit-view-retry-"));
    const ride = join(dir, "ride.kex"), target = join(dir, "ride.sock");
    try {
        await copyFile("src/authoring/first-drop.kex", ride);
        let loads = 0, polls = 0;
        const snapshots = new Set<string>();
        page.on("response", async response => {
            if (new URL(response.url()).pathname === "/__kexedit/ride" && response.ok()) {
                snapshots.add(await response.text());
                polls++;
            }
        });
        await page.route("**/assets/kexedit_view-*.wasm", async route => {
            if (++loads === 1) await route.fulfill({ status: 503 });
            else await route.continue();
        });
        const host = startView(dir, ride, target);
        const exited = once(host, "exit");
        const output = createInterface({ input: host.stdout });
        try {
            const { value: url } = await output[Symbol.asyncIterator]().next();
            await page.goto(url);
            await expect.poll(() => polls).toBeGreaterThanOrEqual(3);
            expect(snapshots.size).toBe(1);
            expect(loads).toBe(2);
            await expect(page.locator('[data-region="shell"]')).toHaveAttribute("data-ride-length", "650");
            await expect(page.getByRole("alert")).toHaveCount(0);
            execFileSync(cli, words("stop", "--target", target));
            expect((await exited)[0]).toBe(0);
        } finally {
            output.close();
            host.kill("SIGTERM");
            await exited;
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("host view recovers when the host starts on a ride that fails to solve", async ({ page }) => {
    await page.addInitScript(() => {
        const instantiate = WebAssembly.Instance;
        let solves = 0;
        WebAssembly.Instance = new Proxy(instantiate, {
            construct(target, args: ConstructorParameters<typeof WebAssembly.Instance>) {
                const instance = new target(...args);
                const solve = instance.exports.view_solve;
                if (typeof solve !== "function") return instance;
                return { exports: { ...instance.exports, view_solve(...input: number[]) {
                    document.documentElement.dataset.viewSolves = String(++solves);
                    return solve(...input);
                } } };
            },
        });
    });
    let polls = 0;
    page.on("response", response => {
        if (new URL(response.url()).pathname === "/__kexedit/ride" && response.ok()) polls++;
    });
    const dir = await mkdtemp(join(tmpdir(), "kexedit-view-"));
    const ride = join(dir, "ride.kex");
    const target = join(dir, "ride.sock");
    const cliRun = (...args: string[]) => execFileSync(cli, words(...args), { encoding: "utf8" });
    try {
        await copyFile("src/authoring/first-drop.kex", ride);
        cliRun("apply", ride, '[{"p":["transitions",0,"to"],"od":-0.2497659112738484,"oi":1e100}]');
        const host = startView(dir, ride, target);
        const exited = once(host, "exit");
        const output = createInterface({ input: host.stdout });
        try {
            const { value: url } = await output[Symbol.asyncIterator]().next();
            await page.goto(url);
            // Playwright's FORCE_COLOR makes Bun color stderr.
            const solved = spawnSync(cli, words("solve", "--target", target),
                { encoding: "utf8", env: { ...process.env, FORCE_COLOR: undefined, NO_COLOR: "1" } });
            expect(solved.status).toBe(2);
            const alert = page.getByRole("alert");
            await expect(alert).toContainText(solved.stderr.trim().replace(/^evaluation error: /, ""));
            await expect.poll(() => polls).toBeGreaterThanOrEqual(4);
            await expect(page.locator("html")).toHaveAttribute("data-view-solves", "1");
            // The first ride the view can show arrives through a followed edit.
            cliRun("apply", "--target", target, '[{"p":["transitions",0,"to"],"od":1e100,"oi":-0.2497659112738484}]');
            const shell = page.locator('[data-region="shell"]');
            await expect(shell).toHaveAttribute("data-ride-length", "650");
            await expect(alert).toHaveCount(0);
            cliRun("stop", "--target", target);
            expect((await exited)[0]).toBe(0);
        } finally {
            output.close();
            host.kill("SIGTERM");
            await exited;
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
