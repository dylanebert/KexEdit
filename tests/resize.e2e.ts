import { expect, test } from '@playwright/test';
import { openFixture } from './ride-fixture';

test('ordinary timeline keeps its height and all four lanes without a splitter', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 320, height: 480 });
    await page.goto('/');
    await page.locator('[data-shell-ready="true"]').waitFor();
    const canvas = page.locator('canvas');
    const original = (await canvas.elementHandle())!;
    const timeline = page.locator('[data-region="timeline"]');
    const play = page.getByRole('button', { name: 'Play', exact: true });
    const readout = page.locator('[data-readout="time"]');
    const height = (await timeline.boundingBox())!.height;
    const lanes = page.locator('[data-region="timeline-lane"]');
    await expect(lanes).toHaveCount(4);
    await expect(page.getByRole('separator')).toHaveCount(0);
    for (const size of [{ width: 320, height: 480 }, { width: 600, height: 520 }, { width: 900, height: 600 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(size);
        const view = (await canvas.boundingBox())!;
        const track = (await timeline.boundingBox())!;
        expect(view).toMatchObject({ x: 0, y: 0, width: size.width });
        expect(view.height).toBeGreaterThan(0);
        expect(track).toMatchObject({ x: 0, y: view.height, width: size.width });
        expect(track.height).toBe(height);
        expect(track.y + track.height).toBe(size.height);
        for (const lane of await lanes.all()) {
            const box = (await lane.boundingBox())!;
            expect(box.height).toBeGreaterThan(0);
            expect(box.y).toBeGreaterThan(track.y);
            expect(box.y + box.height).toBeLessThanOrEqual(size.height);
        }
        const control = (await play.boundingBox())!, time = (await readout.boundingBox())!;
        expect(control.x + control.width).toBeLessThanOrEqual(time.x);
        expect(time.x + time.width).toBeLessThanOrEqual(size.width);
    }
    await page.setViewportSize({ width: 600, height: 220 });
    expect((await timeline.boundingBox())!.height).toBe(height);
    await lanes.last().scrollIntoViewIfNeeded();
    const lastLane = (await lanes.last().boundingBox())!;
    expect(lastLane.y).toBeGreaterThanOrEqual(0);
    expect(lastLane.y + lastLane.height).toBeLessThanOrEqual(220);
    await expect(page.locator('[data-region="context"], [data-region="status"], input[type="file"]')).toHaveCount(0);
    expect(await original.evaluate(node => node === document.querySelector('canvas'))).toBe(true);
});

test('ordinary transport stays out of the tab order', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/?stepped');
    await page.locator('[data-shell-ready="true"]').waitFor();
    await page.locator('[data-shallot-loading]').waitFor({ state: 'detached' });
    await openFixture(page);
    const ruler = page.getByRole('slider');
    const play = page.locator('[data-action="play-pause"]');
    await page.keyboard.press('Shift+ArrowRight');
    await expect(ruler).toHaveAttribute('aria-valuenow', '100');

    await page.evaluate(() => {
        document.body.insertAdjacentHTML('afterbegin', '<button id="tab-before">before</button>');
        document.body.insertAdjacentHTML('beforeend', '<button id="tab-after">after</button>');
    });
    await page.locator('#tab-before').focus();
    await page.keyboard.press('Tab');
    await expect(page.locator('#tab-after')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('#tab-before')).toBeFocused();
    await play.click();
    expect(await play.evaluate(el => el.matches(':focus-visible'))).toBe(false);
    await page.keyboard.press('Space');
    await expect(play).toHaveAccessibleName('Play');
    await page.keyboard.press('Space');
    await expect(play).toHaveAccessibleName('Pause');
});
