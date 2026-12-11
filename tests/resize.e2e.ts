import { expect, test } from '@playwright/test';
import { openFixture } from './ride-fixture';

test('ordinary view and timeline fill the viewport from narrow to wide', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 320, height: 480 });
    await page.goto('/');
    await page.locator('[data-shell-ready="true"]').waitFor();
    const canvas = page.locator('canvas');
    const original = (await canvas.elementHandle())!;
    const timeline = page.locator('[data-region="timeline"]');
    const play = page.getByRole('button', { name: 'Play', exact: true });
    const readout = page.locator('[data-readout="time"]');
    for (const size of [{ width: 320, height: 480 }, { width: 600, height: 520 }, { width: 900, height: 600 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(size);
        const view = (await canvas.boundingBox())!;
        const track = (await timeline.boundingBox())!;
        expect(view).toMatchObject({ x: 0, y: 0, width: size.width });
        expect(view.height).toBeGreaterThan(0);
        expect(track).toMatchObject({ x: 0, y: view.height, width: size.width });
        expect(track.y + track.height).toBe(size.height);
        const control = (await play.boundingBox())!, time = (await readout.boundingBox())!;
        expect(control.x + control.width).toBeLessThanOrEqual(time.x);
        expect(time.x + time.width).toBeLessThanOrEqual(size.width);
    }
    await expect(page.locator('[data-region="context"], [data-region="status"], input[type="file"]')).toHaveCount(0);
    expect(await original.evaluate(node => node === document.querySelector('canvas'))).toBe(true);
});

test('timeline splitter preserves the canvas, transport and ordinary tab order', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/?stepped');
    await page.locator('[data-shell-ready="true"]').waitFor();
    await page.locator('[data-shallot-loading]').waitFor({ state: 'detached' });
    await openFixture(page);
    const canvas = page.locator('canvas');
    const original = (await canvas.elementHandle())!;
    const ruler = page.getByRole('slider');
    const play = page.locator('[data-action="play-pause"]');
    await page.keyboard.press('Shift+ArrowRight');
    await expect(ruler).toHaveAttribute('aria-valuenow', '100');
    await page.evaluate(() => window.kexeditSubject!.step(0));
    const originalFrame = await canvas.screenshot();
    await expect(page.getByRole('separator')).toHaveCount(1);
    const divider = page.getByRole('separator', { name: 'Timeline height' });
    const value = async () => Number(await divider.getAttribute('aria-valuenow'));
    const start = await value();
    const beginDrag = async () => {
        const box = (await divider.boundingBox())!;
        const x = box.x + box.width / 2, y = box.y + box.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        return { x, y };
    };
    const { x, y } = await beginDrag();
    await page.mouse.move(x, y - 90, { steps: 5 });
    expect(await value()).toBe(start + 90);
    await expect(page.locator('.shell')).toHaveAttribute('data-resizing', 'horizontal');
    await page.mouse.move(x, y + 1000);
    expect(await value()).toBe(Number(await divider.getAttribute('aria-valuemin')));
    await page.mouse.move(x, y - 2000);
    expect(await value()).toBe(Number(await divider.getAttribute('aria-valuemax')));
    await page.mouse.move(x, y);
    await page.mouse.up();
    expect(await value()).toBe(start);
    await expect(page.locator('.shell')).not.toHaveAttribute('data-resizing');
    for (const interruption of ['pointercancel', 'lostpointercapture', 'blur']) {
        await beginDrag();
        if (interruption === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')));
        else await divider.dispatchEvent(interruption, { pointerId: 1 });
        await expect(page.locator('.shell')).not.toHaveAttribute('data-resizing');
        await page.mouse.up();
    }
    await page.mouse.move(20, 20);
    await page.evaluate(() => window.kexeditSubject!.step(0));
    expect((await canvas.screenshot()).equals(originalFrame)).toBe(true);
    expect(await original.evaluate(node => node === document.querySelector('canvas'))).toBe(true);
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
