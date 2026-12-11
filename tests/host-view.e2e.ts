import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { expect, test } from "@playwright/test";

const cli = "src/authoring/cli.ts";

test.use({ headless: true, trace: "off" });

test("host view requires its handle and follows apply and undo without replacing the editor", async ({ page, request }) => {
    const dir = await mkdtemp(join(tmpdir(), "kexedit-view-"));
    const ride = join(dir, "ride.json");
    const target = join(dir, "ride.sock");
    const remote = (verb: string, ...args: string[]) =>
        execFileSync("bun", [cli, verb, "--target", target, ...args], { encoding: "utf8" });
    try {
        await copyFile("src/authoring/first-drop.ride.json", ride);
        const host = spawn("bun", [cli, "host", ride, "--target", target, "--view", "--no-open"],
            { stdio: ["ignore", "pipe", "inherit"] });
        const exited = once(host, "exit");
        const output = createInterface({ input: host.stdout });
        try {
            const { value: url } = await output[Symbol.asyncIterator]().next();
            expect(typeof url === "string" && /^http:\/\/127\.0\.0\.1:\d+\/\?view=[\w-]{43}$/.test(url)).toBe(true);
            const endpoint = new URL("/__kexedit/ride", url).href;
            const headers = { Authorization: `Bearer ${new URL(url).searchParams.get("view")}` };
            expect((await request.get(new URL("/", url).href)).status()).toBe(403);
            expect((await request.get(endpoint)).status()).toBe(403);
            expect((await request.get(endpoint, { headers: { Authorization: "Bearer wrong" } })).status()).toBe(403);
            expect((await request.get(endpoint, { headers: { ...headers, Origin: "https://example.com" } })).status()).toBe(403);
            expect((await request.post(endpoint, { headers })).status()).toBe(405);
            const response = await request.get(endpoint, { headers });
            expect(response.headers()["cache-control"]).toBe("no-store");
            expect(await response.text()).toBe(remote("get"));

            const navigation = await page.goto(url);
            expect(navigation?.headers()["referrer-policy"]).toBe("no-referrer");
            expect(await page.evaluate(() => window.kexedit)).toBeUndefined();
            const shell = page.locator('[data-region="shell"]');
            await expect(shell).toHaveAttribute("data-ride-version", "5");
            const assertLength = async (length: string) => {
                await expect(shell).toHaveAttribute("data-ride-length", length);
                await expect(shell).toHaveAttribute("data-ride-end-tick", length);
                await expect(page.getByRole("slider", { name: "Timeline playhead" })).toHaveAttribute("aria-valuemax", length);
            };
            await assertLength("650");
            const canvas = (await page.locator("canvas").elementHandle())!;
            remote("apply", '[{"p":["length"],"od":650,"oi":651}]');
            await assertLength("651");
            remote("undo");
            await assertLength("650");
            expect(await canvas.evaluate(node => node === document.querySelector("canvas"))).toBe(true);
            remote("stop");
            expect((await exited)[0]).toBe(0);
            await expect(request.get(endpoint, { headers })).rejects.toThrow();
        } finally {
            output.close();
            host.kill("SIGTERM");
            await exited;
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
