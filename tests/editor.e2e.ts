import { expect, test, type Page } from "@playwright/test";

import { PNG } from "pngjs";
import { requireHostAdapter } from "./headless-device";
import { openFixture } from "./ride-fixture";
import { KERNEL_MAX_MEMORY, KERNEL_WASM_BASE64 } from "../src/trajectory/kernel.wasm";

const shell = '[data-region="shell"][data-shell-ready="true"]';
async function step(page: Page, dt = 0) {
    await page.evaluate(dt => window.kexeditSubject!.step(dt), dt);
}
async function start(page: Page) {
    await page.goto("/?stepped");
    await page.locator(shell).waitFor();
    await page.locator('[data-shallot-loading]').waitFor({ state: "detached" });
}
async function canvasPixels(page: Page) {
    const png = await page.locator("canvas").screenshot();
    return page.evaluate(async base64 => {
        const image = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))]));
        const canvas = new OffscreenCanvas(image.width, image.height);
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(image, 0, 0);
        const result = { width: image.width, height: image.height,
            rgba: Array.from(ctx.getImageData(0, 0, image.width, image.height).data) };
        image.close();
        return result;
    }, png.toString("base64"));
}
function watchErrors(page: Page) {
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    return errors;
}

test("startup has no ride until a saved ride is opened", async ({ page }) => {
    // An old live bookmark opens the ordinary editor, not a retired handle picker.
    await page.goto("/?stepped&live");
    await expect(page.getByLabel("Session handle")).toHaveCount(0);
    await page.locator(shell).waitFor();
    await page.locator('[data-shallot-loading]').waitFor({ state: "detached" });
    const inspect = () => page.evaluate(() => window.kexeditSubject!.inspectScene());
    const play = page.getByRole("button", { name: "Play", exact: true });
    const ruler = page.getByRole("slider", { name: "Timeline playhead" });
    const spans = page.locator(".timeline-span");
    expect(await inspect()).toEqual({ rides: 0, paths: 0, cars: 0 });
    await expect(spans).toHaveCount(0);
    await expect(play).toBeDisabled();
    await expect(ruler).toBeDisabled();
    await page.keyboard.press("Space");
    await page.keyboard.press("End");
    await expect(ruler).toHaveAttribute("aria-valuenow", "0");
    await expect(page.locator('[data-region="playhead"]')).toHaveCount(0);

    await openFixture(page);
    await step(page);
    expect(await inspect()).toEqual({ rides: 1, paths: 1, cars: 4 });
    const scene = await page.evaluate(() => window.kexeditSubject!.inspectRide());
    expect(scene.segments).toBeGreaterThan(0);
    expect(scene.carOpacities).toEqual([1, 1, 1, 1]);
    // First-drop prescribes free motion across the full Velocity lane, not a target speed.
    await expect(spans).toHaveCount(5);
    const velocity = page.locator('[data-lane="3"] .timeline-span');
    await expect(velocity).toHaveCount(1);
    await expect(velocity).toHaveText("Free");
    await expect(velocity).toHaveAttribute("data-quantity", "free");
    await expect(velocity).toHaveAttribute("data-start", "0");
    await expect(velocity).toHaveAttribute("data-end", "650");
    await expect(ruler).toHaveAttribute("aria-valuemax", "650");
    await expect(play).toBeEnabled();
});

async function checkRenderingDevice(page: Page, browserVersion: string) {
    const grant = await page.evaluate(() => {
        const { adapter, device } = window.kexeditSubject!.app!.world.gpu;
        const info = device.adapterInfo as (GPUAdapterInfo & { backend?: string }) | undefined;
        const deviceIdentity = [info?.vendor, info?.architecture, info?.device, info?.description].filter(Boolean).join(" ");
        return { adapter, deviceIdentity, features: [...device.features], limits: {
            maxBindGroups: device.limits.maxBindGroups,
            maxStorageBuffersPerShaderStage: device.limits.maxStorageBuffersPerShaderStage,
        }, backend: info?.backend ?? "not exposed" };
    });
    console.info("KexEdit Chromium rendering device", browserVersion, JSON.stringify(grant));
    expect(grant.adapter).toBeDefined();
    if (process.env.KEXEDIT_BROWSER_ADAPTER) {
        const expected = process.env.KEXEDIT_BROWSER_ADAPTER;
        requireHostAdapter(expected, grant.adapter!);
        if (grant.deviceIdentity) requireHostAdapter(expected, { ...grant.adapter!, identity: grant.deviceIdentity });
    }
    expect(grant.features).toContain("indirect-first-instance");
    expect(grant.limits.maxBindGroups).toBeGreaterThanOrEqual(4);
    expect(grant.limits.maxStorageBuffersPerShaderStage).toBeGreaterThanOrEqual(8);
}

test("built first drop renders on the granted device and accepts input", { tag: "@host-editor" }, async ({ page, browser }, testInfo) => {
    const errors = watchErrors(page);
    await start(page);
    await checkRenderingDevice(page, browser.version());
    const pathPixels = async (name: string) => {
        const { data } = PNG.sync.read(await page.locator("canvas").screenshot({ path: testInfo.outputPath(`${name}.png`) }));
        let count = 0;
        for (let i = 0; i < data.length; i += 4) {
            const r = data[i], g = data[i + 1], b = data[i + 2];
            if (r > 130 && g < 0.45 * r && b < 0.35 * r) count++;
        }
        return count;
    };
    const empty = await pathPixels("welcome");
    await openFixture(page);
    await step(page);
    expect(await pathPixels("first-drop"), "first-drop pitch path, not just the welcome grid").toBeGreaterThan(empty + 20);
    await expect(page.locator('[data-lane="3"] .timeline-span')).toHaveText("Free");
    const ruler = page.getByRole("slider", { name: "Timeline playhead" });
    await expect(ruler).toHaveAttribute("aria-valuemax", "650");
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await step(page, 0.05);
    await expect(ruler).toHaveAttribute("aria-valuenow", "5");
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await page.keyboard.press("Home");
    await expect(ruler).toHaveAttribute("aria-valuenow", "0");
    expect(errors).toEqual([]);
});

for (const mode of ["missing adapter", "rejected device"] as const) test(`built editor blocks readiness with ${mode}`, { tag: "@host-editor" }, async ({ page }) => {
    const errors = watchErrors(page);
    await page.addInitScript(mode => {
        if (mode === "missing adapter") {
            Object.defineProperty(navigator.gpu, "requestAdapter", { value: async () => null });
        } else {
            GPUAdapter.prototype.requestDevice = async () => { throw new Error("controlled device denial"); };
        }
    }, mode);
    await page.goto("/?stepped");
    const block = page.locator('[data-region="capability-block"]');
    await expect(block).toBeVisible();
    await expect(block).toContainText(mode === "missing adapter" ? "No compatible WebGPU adapter" : "Shallot failed to initialize");
    if (mode === "rejected device") expect(errors.join("\n")).toContain("controlled device denial");
    await expect(page.locator(shell)).toHaveCount(0);
    expect(await page.evaluate(() => window.kexeditSubject!.app)).toBeUndefined();
});

test("the shipped reference ABI still runs in Chromium independently of the editor", { tag: "@shipped-kernel" }, async ({ page, browser }) => {
    const errors = watchErrors(page);
    await start(page);
    if (process.env.KEXEDIT_BROWSER_ADAPTER) await checkRenderingDevice(page, browser.version());
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    const boundary = await page.evaluate(({ base64, maximum }) => {
        const memory = new WebAssembly.Memory({ initial: 128, maximum, shared: true });
        const module = new WebAssembly.Module(Uint8Array.from(atob(base64), ch => ch.charCodeAt(0)));
        const instance = new WebAssembly.Instance(module, { env: { memory } });
        return (instance.exports.boundaryFloats as () => number)();
    }, { base64: KERNEL_WASM_BASE64, maximum: KERNEL_MAX_MEMORY / 65536 });
    expect(boundary).toBe(9);
    expect(await openFixture(page)).toEqual({ version: 5, length: 650, endReason: "complete", endTick: 650 });
    await step(page);
    expect(await page.evaluate(() => window.kexeditSubject!.inspectRide().segments)).toBeGreaterThan(0);
    expect(errors).toEqual([]);
});

test("built stepped page presents the editor, accepts transport, timeline and orbit input, and remounts cleanly", async ({ page }, testInfo) => {
    const errors = watchErrors(page);
    await start(page);
    await openFixture(page);
    await step(page);
    console.info("KexEdit browser adapter", await page.evaluate(() => window.kexeditSubject!.adapter()));
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    await expect(page.locator("canvas")).toHaveCount(1);
    const canvas = page.locator("canvas");
    const view = await canvas.boundingBox();
    await expect(page.locator('[data-region="context"], [data-region="status"]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Open saved ride…' })).toHaveCount(0);
    const frame = await canvasPixels(page);
    expect(frame.width).toBeGreaterThan(400);
    expect(frame.height).toBeGreaterThan(200);
    expect(frame.rgba.some((v, i) => v !== frame.rgba[i % 4])).toBe(true);
    await page.screenshot({ path: testInfo.outputPath("editor.png") });
    await testInfo.attach("editor", { path: testInfo.outputPath("editor.png"), contentType: "image/png" });

    const ruler = page.getByRole("slider", { name: "Timeline playhead" });
    const playIcon = page.getByRole("button", { name: "Play", exact: true }).locator("svg");
    await expect(playIcon).toHaveAttribute("fill", "currentColor");
    await expect(playIcon).toHaveAttribute("stroke-width", "0");
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await step(page, 0.05);
    await expect(ruler).toHaveAttribute("aria-valuenow", "5");
    const pauseIcon = page.getByRole("button", { name: "Pause", exact: true }).locator("svg");
    await expect(pauseIcon).toHaveAttribute("fill", "currentColor");
    await expect(pauseIcon).toHaveAttribute("stroke-width", "0");
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await step(page, 0.05);
    await expect(ruler).toHaveAttribute("aria-valuenow", "5");
    await page.keyboard.press("Home");
    await expect(ruler).toHaveAttribute("aria-valuenow", "0");
    await page.keyboard.press("Shift+ArrowRight");
    await expect(ruler).toHaveAttribute("aria-valuenow", "100");
    const bounds = await ruler.boundingBox();
    await page.mouse.click(bounds!.x + bounds!.width * 0.5, bounds!.y + bounds!.height / 2);
    expect(Number(await ruler.getAttribute("aria-valuenow"))).toBeGreaterThan(300);
    const surface = page.locator('[data-region="timeline-surface"]');
    const span = Number(await surface.getAttribute("data-view-span"));
    await page.mouse.wheel(0, -300);
    await expect.poll(async () => Number(await surface.getAttribute("data-view-span"))).toBeLessThan(span);
    await page.keyboard.press("f");
    await expect.poll(async () => Number(await surface.getAttribute("data-view-span"))).toBeCloseTo(span, 3);

    await page.keyboard.press("Home"); await step(page);
    const before = await canvasPixels(page);
    await page.mouse.move(view!.x + view!.width * 0.5, view!.y + view!.height * 0.5);
    await page.mouse.down(); await step(page, 1 / 60);
    await page.mouse.move(view!.x + view!.width * 0.65, view!.y + view!.height * 0.6, { steps: 5 });
    await step(page, 1 / 60); await page.mouse.up(); await step(page, 1 / 60);
    const after = await canvasPixels(page);
    expect(after.rgba.filter((v, i) => Math.abs(v - before.rgba[i]) > 8).length).toBeGreaterThan(100);

    await page.mouse.wheel(0, -300);
    await step(page, 1 / 60);
    const zoomed = await canvasPixels(page);
    expect(zoomed.rgba.filter((v, i) => Math.abs(v - after.rgba[i]) > 8).length).toBeGreaterThan(100);
    await page.screenshot({ path: testInfo.outputPath("editor-orbit-zoom.png") });
    await testInfo.attach("editor-orbit-zoom", { path: testInfo.outputPath("editor-orbit-zoom.png"), contentType: "image/png" });

    await page.evaluate(() => window.kexeditSubject!.unmount());
    await expect(canvas).toHaveCount(0);
    expect(await page.evaluate(() => window.kexeditSubject!.app === undefined)).toBe(true);
    await page.evaluate(() => window.kexeditSubject!.mount());
    await page.locator(shell).waitFor();
    await expect(canvas).toHaveCount(1);
    await openFixture(page);
    await expect(ruler).toHaveAttribute("aria-valuenow", "0");
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await step(page, 0.05);
    await expect(ruler).toHaveAttribute("aria-valuenow", "5");
    expect(errors).toEqual([]);
});

test("rider and observed motion toggle independently, and rider view owns the rendered camera", async ({ page }) => {
    const errors = watchErrors(page);
    await start(page);
    const rider = page.getByRole("button", { name: "Rider view" });
    const observed = page.getByRole("button", { name: "Observed motion" });
    const camera = () => page.evaluate(() => window.kexeditSubject!.inspectCamera());
    const ride = () => page.evaluate(() => window.kexeditSubject!.inspectRide());
    const pressed = async (r: boolean, o: boolean) => {
        await expect(rider).toHaveAttribute("aria-pressed", String(r));
        await expect(observed).toHaveAttribute("aria-pressed", String(o));
    };
    await expect(rider).toBeDisabled();
    await expect(observed).toBeDisabled();
    await page.keyboard.press("r");
    await page.keyboard.press("o");
    await openFixture(page);
    const view = (await page.locator("canvas").boundingBox())!;
    const center = () => page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
    await step(page, 1 / 60);
    await pressed(false, false);
    await expect(rider).toHaveAttribute("aria-keyshortcuts", "R");
    await expect(observed).toHaveAttribute("aria-keyshortcuts", "O");
    await page.keyboard.press("Shift+r");
    await page.locator("body").dispatchEvent("keydown", { key: "o", repeat: true, bubbles: true });
    await page.evaluate(() => {
        const input = document.createElement("input");
        document.body.append(input);
        input.focus();
    });
    await page.keyboard.type("ro");
    await page.locator("input:focus").evaluate(el => el.remove());
    await pressed(false, false);
    await observed.click();
    await pressed(false, true);
    await page.keyboard.press("o");
    await pressed(false, false);

    await center();
    await page.mouse.wheel(0, -160);
    await step(page, 1 / 60);
    const orbit = await camera(); // enter while the orbit is still damping
    const expectOrbit = async () => {
        const restored = await camera();
        expect(restored.rotation).toEqual(orbit.rotation);
        // Orbit computes the first pose before rounding its damped fields to f32.
        restored.position.forEach((value, axis) => expect(value).toBeCloseTo(orbit.position[axis], 4));
    };
    await page.mouse.wheel(0, 500); // queued before entry, must not mutate the saved orbit
    await page.keyboard.press("r");
    await step(page, 1 / 60);
    await pressed(true, false);
    expect((await ride()).carOpacities).toEqual([0, 0, 0, 0]);
    const eye = await camera();
    expect(eye).not.toEqual(orbit);
    for (const button of ["left", "middle", "right"] as const) {
        await page.mouse.down({ button });
        await page.mouse.move(view.x + view.width * 0.6, view.y + view.height * 0.6);
        await page.keyboard.down("w");
        await page.mouse.wheel(0, 280);
        await step(page, 0.05);
        expect(await camera()).toEqual(eye);
        await page.keyboard.up("w");
        await page.mouse.up({ button });
        await center();
    }
    await page.keyboard.press("o");
    await pressed(true, true);
    await rider.click();
    await step(page, 1 / 60);
    await pressed(false, true);
    await expectOrbit();
    expect((await ride()).carOpacities).toEqual([1, 1, 1, 1]);

    // Leave POV during an in-flight fly gesture, then release it before restoring input.
    await rider.click();
    await step(page);
    await center();
    await page.mouse.down({ button: "right" });
    await page.keyboard.down("w");
    await page.keyboard.press("r");
    await page.mouse.wheel(0, 200);
    await step(page, 0.05);
    await expectOrbit();
    await page.keyboard.up("w");
    await page.mouse.up({ button: "right" });
    await step(page, 0.05);
    await expectOrbit();
    expect(errors).toEqual([]);
});

test("built refused ride shows its unsolved tail and keeps the authored timeline endpoint", async ({ page }) => {
    const errors = watchErrors(page);
    await start(page);
    expect(await openFixture(page, "stalled")).toEqual({ version: 3, length: 100, endReason: "stalled", endTick: 12 });
    await expect(page.locator('[data-region="dead-tail"]')).toBeVisible();
    await expect(page.locator('[data-region="end-mark"]')).toBeVisible();
    const ruler = page.getByRole("slider", { name: "Timeline playhead" });
    await expect(ruler).toHaveAttribute("aria-valuemax", "100");
    await page.keyboard.press("End"); await step(page);
    await expect(ruler).toHaveAttribute("aria-valuenow", "100");
    expect(await page.evaluate(() => window.kexeditSubject!.inspectRide())).toMatchObject({
        length: 100, endReason: "stalled", endTick: 12, held: true,
    });
    expect(errors).toEqual([]);
});
