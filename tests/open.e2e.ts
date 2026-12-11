import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { expect, test } from "@playwright/test";
import { savedRideRoute } from "../src/authoring/saved-ride-route";

const cli = "src/authoring/cli.ts";

test("open --no-open serves only the named ride and reloads a CLI edit", async ({ page, request }) => {
    const dir = await mkdtemp(join(tmpdir(), "kexedit-open-"));
    const ride = join(dir, "ride.json");
    const other = join(dir, "other.json");
    try {
        await copyFile("src/authoring/first-drop.ride.json", ride);
        await copyFile("src/authoring/straight.ride.json", other);
        const original = await readFile(ride, "utf8");
        const host = spawn("bun", [cli, "open", ride, "--no-open"], { stdio: ["ignore", "pipe", "inherit"] });
        const exited = once(host, "exit");
        const output = createInterface({ input: host.stdout });
        try {
            const { value: url } = await output[Symbol.asyncIterator]().next();
            expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?ride$/);
            await page.goto(url);
            const shell = page.locator('[data-region="shell"]');
            await expect(shell).toHaveAttribute("data-ride-version", "5");
            await expect(shell).toHaveAttribute("data-ride-length", "650");
            await expect(shell).toHaveAttribute("data-ride-end-tick", "650");
            expect(await readFile(ride, "utf8")).toBe(original);

            const endpoint = new URL(savedRideRoute, url).href;
            const response = await request.get(endpoint);
            expect(response.headers()["cache-control"]).toBe("no-store");
            expect(await response.text()).toBe(original);
            expect((await request.get(`${endpoint}?path=${encodeURIComponent(other)}`)).status()).toBe(404);
            expect((await request.get(`${endpoint}/${encodeURIComponent(other)}`)).status()).toBe(404);
            expect((await request.post(endpoint, { data: { path: other } })).status()).toBe(405);
            expect((await request.get(endpoint, { headers: { Origin: "https://example.com" } })).status()).toBe(403);

            execFileSync("bun", [cli, "apply", ride, '[{"p":["length"],"od":650,"oi":651}]']);
            await page.reload();
            await expect(shell).toHaveAttribute("data-ride-version", "5");
            await expect(shell).toHaveAttribute("data-ride-length", "651");
            await expect(shell).toHaveAttribute("data-ride-end-tick", "651");
        } finally {
            output.close();
            host.kill("SIGTERM");
            await exited;
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
