import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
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
        await copyFile("src/authoring/geometric-handoff.ride.json", ride);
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
            await expect(shell).toHaveAttribute("data-ride-version", "4");
            await expect(shell).toHaveAttribute("data-ride-length", "75");
            await expect(shell).toHaveAttribute("data-ride-end-tick", "75");
            expect(await readFile(ride, "utf8")).toBe(original);

            const endpoint = new URL(savedRideRoute, url).href;
            const response = await request.get(endpoint);
            expect(response.headers()["cache-control"]).toBe("no-store");
            expect(await response.text()).toBe(original);
            expect((await request.get(`${endpoint}?path=${encodeURIComponent(other)}`)).status()).toBe(404);
            expect((await request.get(`${endpoint}/${encodeURIComponent(other)}`)).status()).toBe(404);
            expect((await request.post(endpoint, { data: { path: other } })).status()).toBe(405);
            expect((await request.get(endpoint, { headers: { Origin: "https://example.com" } })).status()).toBe(403);

            const edited = execFileSync("bun", [cli, "span", "set", ride, "2", "normalG", "-10"]);
            await writeFile(other, edited);
            await rename(other, ride);
            await page.reload();
            await expect(shell).toHaveAttribute("data-ride-version", "4");
            await expect(shell).toHaveAttribute("data-ride-length", "75");
            await expect(shell).toHaveAttribute("data-ride-end-tick", "50");
            await expect(page.locator('[data-region="dead-tail"]')).toBeVisible();
        } finally {
            output.close();
            host.kill("SIGTERM");
            await exited;
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
