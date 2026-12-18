import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

const drop = readFileSync("src/authoring/first-drop.kex", "utf8");
const handoff = readFileSync("src/authoring/geometric-handoff.kex", "utf8");
const asset = "**/assets/kexedit_view-*.wasm";

test("the built consumer rejects a broken binding, then opens a ride when restored", async ({ page }) => {
    let requests = 0;
    await page.route(asset, route => {
        requests++;
        return route.fulfill({ contentType: "application/wasm", body: "broken binding" });
    });
    await page.goto("/");
    await page.locator('[data-shell-ready="true"]').waitFor();
    const result = await page.evaluate(async text => {
        try { await window.kexedit!.openRide(text); return "unexpected solve"; }
        catch (error) { return (error as Error).name; }
    }, drop);
    expect(result).toBe("CompileError");
    expect(requests).toBe(1);
    await expect(page.getByRole("button", { name: "Play", exact: true })).toBeDisabled();
    await page.unroute(asset);
    expect(await page.evaluate(text => window.kexedit!.openRide(text), drop))
        .toEqual({ version: 5, length: 650, endReason: "complete", endTick: 650 });
    const open = await page.evaluate(async ({ handoff, drop }) => {
        let release!: (text: string) => void;
        const delayed = new File([], "older.kex");
        delayed.text = () => new Promise(resolve => { release = resolve; });
        const older = window.kexedit!.openRide(delayed).catch((error: Error) => error.message);
        const newer = await window.kexedit!.openRide(handoff);
        release(drop);
        return { older: await older, newer };
    }, { handoff, drop });
    expect(open).toEqual({ older: "Ride open was superseded",
        newer: { version: 4, length: 75, endReason: "complete", endTick: 75 } });
    const playhead = page.getByRole("slider", { name: "Timeline playhead" });
    await expect(playhead).toHaveAttribute("aria-valuemax", "75");
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect(playhead).not.toHaveAttribute("aria-valuenow", "0");
});
