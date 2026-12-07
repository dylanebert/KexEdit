import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const fixture = "src/authoring/geometric-handoff.ride.json";

test("open a saved v4 ride and reopen the same filename after a CLI edit", async ({ page }) => {
    await page.goto("/?stepped");
    await page.locator('[data-shell-ready="true"]').waitFor();
    const canvas = (await page.locator("canvas").elementHandle())!;
    const ruler = page.getByRole("slider", { name: "Timeline playhead" });
    const status = page.locator('[data-region="status"]');
    const deadTail = page.locator('[data-region="dead-tail"]');
    const opener = page.getByRole("button", { name: "Open saved ride…" });
    const open = async (buffer: Buffer, viaKeyboard = false) => {
        const chosen = page.waitForEvent("filechooser", { timeout: 5000 });
        if (viaKeyboard) await page.keyboard.press("Space");
        else await opener.click({ timeout: 5000 });
        await (await chosen).setFiles({ name: "handoff.ride.json", mimeType: "application/json", buffer });
    };
    const inspectAtEnd = async () => {
        await expect(opener).toBeFocused();
        await page.keyboard.press("End");
        await expect(ruler).toHaveAttribute("aria-valuenow", "75");
        return page.evaluate(async () => {
            const subject = window.kexeditSubject!;
            await subject.step(0);
            return subject.inspectRide();
        });
    };

    await open(await readFile(fixture));
    await expect(status).toHaveText("handoff.ride.json · Read-only");
    await page.evaluate(() => window.kexeditSubject!.step(0));
    await expect(ruler).toHaveAttribute("aria-valuemax", "75");
    const baseline = await inspectAtEnd();
    expect(baseline).toMatchObject({ endReason: "complete", endTick: 75, length: 75, held: false });
    await expect(deadTail).toHaveCount(0);

    const edited = execFileSync("bun", ["run", "kexedit", "span", "set", fixture, "2", "normalG", "-10"]);
    await open(edited, true);
    await expect(ruler).toHaveAttribute("aria-valuenow", "0");
    const reopened = await inspectAtEnd();
    expect(reopened).toMatchObject({ endReason: "unsatisfiable", endTick: 50, length: 75, held: true });
    expect(reopened.trainZ).not.toBeCloseTo(baseline.trainZ);
    expect(reopened.segments).toBeGreaterThan(0);
    expect(reopened.segments).toBeLessThan(baseline.segments);
    await expect(deadTail).toBeVisible();
    await expect(ruler).toHaveAttribute("aria-valuemax", "75");

    await open(Buffer.from("{}"));
    await expect(status).toContainText("Could not open");
    expect(await inspectAtEnd()).toEqual(reopened);
    expect(await canvas.evaluate(node => node === document.querySelector("canvas"))).toBe(true);
});
