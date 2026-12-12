import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

const fixture = "src/authoring/geometric-handoff.ride.json";

async function capture(page: Page, name: string) {
    if (process.env.KEXEDIT_CAPTURE_DIR) {
        await page.screenshot({ path: join(process.env.KEXEDIT_CAPTURE_DIR, `${name}.png`), animations: "disabled" });
    }
}

async function samplePixels(page: Page, samples: { x: number; y: number }[]) {
    const png = await page.screenshot({ scale: "css" });
    return page.evaluate(async ({ png, samples }) => {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(png), ch => ch.charCodeAt(0))]));
        const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d")!;
        context.drawImage(bitmap, 0, 0);
        bitmap.close();
        return samples.map(({ x, y }) => Array.from(context.getImageData(x, y, 1, 1).data.slice(0, 3)));
    }, { png: png.toString("base64"), samples });
}

test("first-drop lane spans meet at the authored tick and selection follows the open ride", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await page.locator('[data-shell-ready="true"]').waitFor();
    const open = (path: string) => page.evaluate(text => window.kexedit!.openRide(text), readFileSync(path, "utf8"));
    const labels = page.locator(".timeline-lane-label");
    await expect(labels).toHaveText(["Normal", "Lateral", "Roll", "Velocity"]);
    await capture(page, "empty-startup");
    const drop = "src/authoring/first-drop.ride.json";
    expect(await open(drop)).toEqual({ version: 5, length: 650, endReason: "complete", endTick: 650 });
    const surface = page.locator('[data-region="timeline-surface"]');
    const pitch = surface.locator('[data-lane="0"] button');
    const ruler = page.getByRole("slider", { name: "Timeline playhead" });
    await expect(pitch).toHaveCount(2);
    for (const span of await pitch.all()) {
        await expect(span).toHaveAttribute("data-quantity", "normalG");
        await expect(span.locator(".timeline-span-header")).toBeVisible();
        await expect(span.locator(".timeline-span-curve path")).toHaveAttribute("d", /\d+\.5,/);
        await expect(span.locator(".timeline-span-curve path")).toHaveCSS("fill", "rgb(142, 192, 124)");
        await expect(span).toHaveText("");
    }
    const tracks = surface.locator(".timeline-lane");
    for (const [i, track] of (await tracks.all()).entries()) {
        const label = (await labels.nth(i).boundingBox())!;
        const lane = (await track.boundingBox())!;
        expect(lane.y).toBe(label.y);
        expect(lane.height).toBe(label.height);
    }
    const holdSamples = [];
    for (const [row, quantity, rgb] of [[1, "lateralG", [251, 73, 52]], [2, "rollRadPerSecond", [131, 165, 152]]] as const) {
        const lane = surface.locator(`[data-lane="${row}"]`);
        const hold = lane.locator('span[data-kind="hold"]');
        await expect(hold).toHaveAttribute("data-quantity", quantity);
        await expect(hold).toHaveCSS("background-color", `rgb(${rgb.join(", ")})`);
        await expect(hold).toHaveCSS("height", "1px");
        await expect(lane.locator("button")).toHaveCount(0);
        const { x, y, width } = (await hold.boundingBox())!;
        holdSamples.push({ x: Math.floor(x + width / 2), y: Math.floor(y), rgb });
    }
    // A computed background can be correct while a covering layer tints the rendered line.
    const painted = await samplePixels(page, holdSamples.flatMap(({ x, y }) => [-1, 0, 1].map(dy => ({ x, y: y + dy }))));
    for (const [i, { rgb }] of holdSamples.entries()) expect(painted.slice(3 * i, 3 * i + 3)).toContainEqual(rgb);
    const free = surface.locator('[data-lane="3"] [data-kind="free"]');
    await expect(free).toHaveText("Free");
    await expect(free).toHaveAttribute("data-end", "650");
    await expect(surface.locator('[data-lane="3"] [data-quantity="speedMps"]')).toHaveCount(0);
    const bounds = (await surface.boundingBox())!;
    const first = (await pitch.first().boundingBox())!;
    const second = (await pitch.last().boundingBox())!;
    const fitWidth = bounds.width / 1.1;
    expect(first.x - bounds.x).toBeCloseTo(0, 1);
    expect(first.width).toBeCloseTo(fitWidth / 2, 1);
    expect(second.x - bounds.x).toBeCloseTo(fitWidth / 2, 1);
    expect(second.width).toBeCloseTo(fitWidth / 2, 1);
    await capture(page, "first-drop-default");
    const assertSampleAlignment = async () => {
        const error = await pitch.last().locator("polyline").evaluate(el => {
            const curve = el as unknown as SVGPolylineElement;
            const track = curve.closest<HTMLElement>('[data-region="timeline-surface"]')!;
            // The second Pitch span begins at tick 325; vertex zero closes the left edge.
            const sample = curve.points.getItem(1 + 450 - 325);
            const x = sample.matrixTransform(curve.getScreenCTM()!).x;
            const { left, width } = track.getBoundingClientRect();
            const expected = left + width * (4.505 - Number(track.dataset.viewStart)) / Number(track.dataset.viewSpan);
            return Math.abs(x - expected);
        });
        expect(error).toBeLessThan(0.1);
    };
    await assertSampleAlignment();
    await pitch.last().hover();
    const spanSeconds = async () => Number(await surface.getAttribute("data-view-span"));
    while (await spanSeconds() > 2) {
        const prior = await spanSeconds();
        await page.mouse.wheel(0, -125);
        await expect.poll(spanSeconds).toBeLessThan(prior);
    }
    await expect(pitch).toHaveCount(1);
    await assertSampleAlignment();
    await capture(page, "first-drop-zoomed");
    await page.keyboard.press("f");
    await expect(pitch).toHaveCount(2);

    const fit = Number(await surface.getAttribute("data-view-span"));
    await pitch.first().hover();
    await page.mouse.wheel(0, -125);
    await expect.poll(async () => Number(await surface.getAttribute("data-view-span"))).toBeLessThan(fit);
    await ruler.press("Shift+ArrowRight");
    await expect(ruler).toHaveAttribute("aria-valuenow", "100");
    await pitch.first().click();
    await expect(pitch.first()).toHaveAttribute("aria-pressed", "true");
    await expect(pitch.first().locator(".timeline-span-header")).toHaveCSS("background-color", "rgb(142, 192, 124)");
    await expect(pitch.last().locator(".timeline-span-header")).not.toHaveCSS("background-color", "rgb(142, 192, 124)");
    await expect(ruler).toHaveAttribute("aria-valuenow", "100");
    await capture(page, "first-drop-selected");

    await open(fixture);
    await expect(surface.locator('[data-lane="0"] .timeline-span')).toHaveCount(3);
    await expect(surface.locator('[data-lane="0"] [data-start="20"][data-end="50"]')).toHaveAttribute("data-quantity", "pitchRadPerMeter");
    await expect(ruler).toHaveAttribute("aria-valuenow", "0");
    const driven = JSON.parse(readFileSync(drop, "utf8"));
    driven.energy = { kind: "driven", target: 10, accel: 1 };
    await page.evaluate(text => window.kexedit!.openRide(text), JSON.stringify(driven));
    await expect(pitch.first()).toHaveAttribute("aria-pressed", "false");
    const heldSpeed = surface.locator('[data-lane="3"] span[data-kind="hold"]');
    await expect(heldSpeed).toHaveCSS("background-color", "rgb(235, 219, 178)");
    await expect(heldSpeed).toHaveCSS("height", "1px");
    await heldSpeed.hover();
    await expect(heldSpeed).toHaveAttribute("title", "Acceleration limit: 1 m/s²");
    await expect(labels).toHaveText(["Normal", "Lateral", "Roll", "Velocity"]);
    await expect(heldSpeed.locator("svg")).toHaveCount(0);
});

test("observed motion keeps timeline interaction and replaces traces with the solved prefix", async ({ page }) => {
    await page.goto("/");
    await page.locator('[data-shell-ready="true"]').waitFor();
    const toggle = page.getByRole("button", { name: "Observed motion" });
    const ruler = page.getByRole("slider", { name: "Timeline playhead" });
    const surface = page.getByRole("group", { name: "Timeline viewport" });
    const labels = page.locator(".timeline-lane-label");
    const spans = surface.locator(".timeline-span");
    const paths = surface.locator(".timeline-trace path");
    const open = (document: unknown) => page.evaluate(text => window.kexedit!.openRide(text), JSON.stringify(document));
    await expect(toggle).toBeDisabled();
    const document = JSON.parse(readFileSync(fixture, "utf8"));
    await open(document);
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(paths).toHaveCount(0);
    await expect(spans).not.toHaveCount(0);
    await ruler.click({ position: { x: 250, y: 10 } });
    const tick = Number(await ruler.getAttribute("aria-valuenow"));
    expect(tick).toBeGreaterThan(0);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(ruler).toHaveAttribute("aria-valuenow", String(tick));
    await expect(spans).toHaveCount(0);
    await expect(paths).toHaveCount(4);
    for (const [i, color] of ["rgb(142, 192, 124)", "rgb(251, 73, 52)", "rgb(131, 165, 152)", "rgb(235, 219, 178)"].entries()) {
        await expect(labels.nth(i)).toHaveCSS("color", color);
        await expect(paths.nth(i)).toHaveCSS("stroke", color);
        await expect(paths.nth(i)).toHaveCSS("stroke-dasharray", "0px, 4px");
        await expect(paths.nth(i)).toHaveCSS("pointer-events", "none");
        await expect(paths.nth(i)).toHaveAttribute("d", /^M0,.*L75,[^ML]+$/);
    }
    await ruler.click({ position: { x: 300, y: 10 } });
    await expect(ruler).not.toHaveAttribute("aria-valuenow", String(tick));
    const scrubbing = await ruler.getAttribute("aria-valuenow");
    const fit = Number(await surface.getAttribute("data-view-span"));
    await surface.hover();
    await page.mouse.wheel(0, -125);
    await expect.poll(async () => Number(await surface.getAttribute("data-view-span"))).toBeLessThan(fit);
    const zoomed = await surface.getAttribute("data-view-span");
    await toggle.click();
    await expect(paths).toHaveCount(0);
    await expect(spans).not.toHaveCount(0);
    await expect(surface).toHaveAttribute("data-view-span", zoomed!);
    await expect(ruler).toHaveAttribute("aria-valuenow", scrubbing!);
    await toggle.click();
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect(ruler).not.toHaveAttribute("aria-valuenow", scrubbing!);

    document.spans[2].parameters.normalG = -10;
    expect(await open(document)).toMatchObject({ endReason: "unsatisfiable", endTick: 50 });
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator('[data-region="dead-tail"]')).toBeVisible();
    for (const path of await paths.all()) await expect(path).toHaveAttribute("d", /^M0,.*L50,[^ML]+$/);
    document.spans[0].parameters.normalG = -10;
    expect(await open(document)).toMatchObject({ endReason: "unsatisfiable", endTick: 0 });
    await expect(paths).toHaveCount(0);
    await expect(spans).toHaveCount(0);
});

test("clicking empty timeline space deselects the span without moving the playhead", async ({ page }) => {
    await page.goto("/");
    await page.locator('[data-shell-ready="true"]').waitFor();
    await page.evaluate(text => window.kexedit!.openRide(text), readFileSync("src/authoring/first-drop.ride.json", "utf8"));
    const span = page.getByRole("button", { name: "Normal transition" }).first();
    const ruler = page.getByRole("slider", { name: "Timeline playhead" });
    await span.click();
    await expect(span).toHaveAttribute("aria-pressed", "true");
    await ruler.press("Home");
    await ruler.press("Shift+ArrowRight");
    await expect(ruler).toHaveAttribute("aria-valuenow", "100");

    await page.locator('[data-lane="3"]').click();
    await expect(span).toHaveAttribute("aria-pressed", "false");
    await expect(ruler).toHaveAttribute("aria-valuenow", "100");
});

test("dragging across an empty timeline lane keeps the span selected", async ({ page }) => {
    await page.goto("/");
    await page.locator('[data-shell-ready="true"]').waitFor();
    await page.evaluate(text => window.kexedit!.openRide(text), readFileSync("src/authoring/first-drop.ride.json", "utf8"));
    const span = page.getByRole("button", { name: "Normal transition" }).first();
    await span.click();
    await expect(span).toHaveAttribute("aria-pressed", "true");

    const { x, y, width, height } = (await page.locator('[data-lane="3"]').boundingBox())!;
    await page.mouse.move(x + width / 4, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x + width / 2, y + height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(span).toHaveAttribute("aria-pressed", "true");
});

test("a one-tick span still paints its quantity header at fit zoom", async ({ page }) => {
    await page.setViewportSize({ width: 1112, height: 800 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await page.locator('[data-shell-ready="true"]').waitFor();
    const ride = JSON.parse(readFileSync("src/authoring/first-drop.ride.json", "utf8"));
    Object.assign(ride.transitions[0], { start: 100, end: 101 });
    await page.evaluate(text => window.kexedit!.openRide(text), JSON.stringify(ride));
    const header = page.locator('[data-lane="0"] [data-quantity="normalG"] .timeline-span-header').first();
    const { x, y, width, height } = (await header.boundingBox())!;
    expect(width).toBeCloseTo(1000 / (650 * 1.1), 1);
    // The opaque header is Normal green mixed with the timeline ground.
    expect(await samplePixels(page, [{ x: Math.floor(x + width / 2), y: Math.floor(y + height / 2) }]))
        .toEqual([[115, 155, 102]]);
});

test("open saved v4 on the ordinary page and reopen a replacement at the same filename", async ({ page }) => {
    await page.goto("/");
    await page.locator('[data-shell-ready="true"]').waitFor();
    expect(await page.evaluate(() => window.kexeditSubject)).toBeUndefined();
    const canvas = (await page.locator("canvas").elementHandle())!;
    const ruler = page.getByRole("slider", { name: "Timeline playhead" });
    const deadTail = page.locator('[data-region="dead-tail"]');
    await expect(page.getByRole("button", { name: "Play", exact: true })).toBeDisabled();
    await expect(ruler).toBeDisabled();
    await expect(page.locator('.timeline-span, [data-region="playhead"]')).toHaveCount(0);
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
        const spans = (lane: number) => page.locator(`[data-lane="${lane}"] .timeline-span`);
        for (const lane of [0, 1, 2]) {
            await expect(spans(lane)).toHaveCount(3);
            expect(await spans(lane).evaluateAll(elements => elements.map(e => [e.getAttribute("data-start"), e.getAttribute("data-end")]))).toEqual([
                ["0", "20"], ["20", "50"], ["50", "75"],
            ]);
        }
        await expect(spans(3)).toHaveCount(1);
        await capture(page, "legacy-v4");
        await page.keyboard.press("End");
        await expect(ruler).toHaveAttribute("aria-valuenow", "75");

        const replacement = JSON.parse(readFileSync(saved, "utf8"));
        replacement.spans[2].parameters.normalG = -10;
        writeFileSync(saved, JSON.stringify(replacement));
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

        const rate = { start: 0, end: 75, values: Array<number>(75).fill(0) };
        const sampledRide = { version: 6, length: 75, initial: replacement.initial, constants: replacement.constants, lanes: {
            pitch: [{ ...rate, quantity: "pitchRadPerSecond", values: rate.values.map((_, i) => i / 1000) }],
            yaw: [{ ...rate, quantity: "yawRadPerSecond" }], roll: [{ ...rate, quantity: "rollRadPerSecond" }],
            speed: [{ start: 0, end: 75, quantity: "free" }],
        } };
        writeFileSync(saved, JSON.stringify(sampledRide));
        const v6 = await page.evaluate(text => window.kexedit!.openRide(text), readFileSync(saved, "utf8"));
        expect(v6).toEqual({ version: 6, length: 75, endReason: "complete", endTick: 75 });
        expect(solve()).toMatchObject({ endReason: v6.endReason, endTick: v6.endTick });
        await expect(deadTail).toHaveCount(0);
        for (const lane of [0, 1, 2]) {
            await expect(spans(lane)).toHaveCount(1);
            await expect(spans(lane)).toHaveAttribute("data-kind", "sampled");
            await expect(spans(lane).locator("polyline")).toHaveAttribute("points", /74\.5,/);
        }
        await expect(spans(3)).toHaveText("Free");
        const openWithLimit = async (limits: number[]) => {
            const driven = { ...sampledRide, lanes: { ...sampledRide.lanes, speed: [{ ...rate,
                quantity: "speedMps", accelerationLimit: limits, values: rate.values.map(() => 10),
            }] } };
            await page.evaluate(text => window.kexedit!.openRide(text), JSON.stringify(driven));
            await expect(spans(3)).toHaveCount(1);
            await expect(spans(3).locator("svg")).toHaveCount(1);
            await expect(spans(3).locator("polyline")).toHaveCount(1);
            return spans(3).locator("polyline").getAttribute("points");
        };
        const limits = rate.values.map((_, i) => i < 37 ? 1 : 2);
        const hoverTick = async (tick: number, limit: number) => {
            const box = (await spans(3).boundingBox())!;
            await page.mouse.move(box.x + box.width * (tick + 0.5) / 75, box.y + box.height / 2);
            await expect(spans(3)).toHaveAttribute("title", `Acceleration limit: ${limit} m/s²`);
        };
        const target = await openWithLimit(limits);
        await hoverTick(36, 1);
        await hoverTick(37, 2);
        expect(await openWithLimit(limits.reverse())).toBe(target);
        await hoverTick(36, 2);
        await hoverTick(37, 2);
        await hoverTick(38, 1);
        await capture(page, "sampled-v6");
        await expect(ruler).toHaveAttribute("aria-valuenow", "0");
        expect(await canvas.evaluate(node => node === document.querySelector("canvas"))).toBe(true);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
