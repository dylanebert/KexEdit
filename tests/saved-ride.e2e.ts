import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const fixture = "src/authoring/geometric-handoff.ride.json";

test("open saved v4 on the ordinary page and reload the same filename after a CLI edit", async ({ page }) => {
    await page.goto("/");
    await page.locator('[data-shell-ready="true"]').waitFor();
    expect(await page.evaluate(() => window.kexeditSubject)).toBeUndefined();
    const canvas = (await page.locator("canvas").elementHandle())!;
    const ruler = page.getByRole("slider", { name: "Timeline playhead" });
    const deadTail = page.locator('[data-region="dead-tail"]');
    const dir = mkdtempSync(join(tmpdir(), "kexedit-saved-"));
    try {
        const saved = join(dir, "handoff.ride.json");
        const solve = () => JSON.parse(execFileSync("bun", ["run", "kexedit", "solve", saved], { encoding: "utf8" }));
        writeFileSync(saved, readFileSync(fixture));
        const baseline = await page.evaluate(text => window.kexedit!.openRide(text), readFileSync(saved, "utf8"));
        expect(baseline).toEqual({ version: 4, length: 75, endReason: "complete", endTick: 75 });
        expect(solve()).toMatchObject({ endReason: baseline.endReason, endTick: baseline.endTick });
        await expect(ruler).toHaveAttribute("aria-valuemax", "75");
        await expect(deadTail).toHaveCount(0);
        await page.keyboard.press("End");
        await expect(ruler).toHaveAttribute("aria-valuenow", "75");

        writeFileSync(saved, execFileSync("bun", ["run", "kexedit", "span", "set", saved, "2", "normalG", "-10"]));
        const reopened = await page.evaluate(({ text, name }) => window.kexedit!.openRide(new File([text], name)),
            { text: readFileSync(saved, "utf8"), name: "handoff.ride.json" });
        expect(reopened).toEqual({ version: 4, length: 75, endReason: "unsatisfiable", endTick: 50 });
        expect(solve()).toMatchObject({ endReason: reopened.endReason, endTick: reopened.endTick });
        await expect(ruler).toHaveAttribute("aria-valuenow", "0");
        await expect(deadTail).toBeVisible();
        await expect(page.locator('[data-region="end-mark"]')).toBeVisible();
        await expect(ruler).toHaveAttribute("aria-valuemax", "75");

        await page.keyboard.press("End");
        await expect(page.evaluate(() => window.kexedit!.openRide("{}"))).rejects.toThrow();
        await expect(ruler).toHaveAttribute("aria-valuenow", "75");
        await expect(deadTail).toBeVisible();
        expect(await canvas.evaluate(node => node === document.querySelector("canvas"))).toBe(true);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
