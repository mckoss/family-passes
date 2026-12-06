import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { failOnErrorsOrCsp, freshApp, storedPasses } from './helpers';

test.beforeEach(async ({ page }) => {
  await freshApp(page);
});

/** A made-up picture three wide by two tall, with a card in its middle. Returns the file's path. */
async function picture(page: Page, testInfo: TestInfo, name: string): Promise<string> {
  const shot = await page.context().newPage();
  await shot.setViewportSize({ width: 1800, height: 1200 });
  await shot.setContent(`<!doctype html><body style="margin:0;height:100vh;display:grid;place-items:center;background:linear-gradient(120deg,#245,#a63)">
    <div style="width:900px;height:560px;border-radius:40px;background:#fdfdf8;font:84px Arial,sans-serif;padding:60px;box-sizing:border-box">City Zoo</div></body>`);
  const path = testInfo.outputPath(name);
  await shot.screenshot({ path });
  await shot.close();
  return path;
}

/** The shape of a drawn picture: its width over its height. Zero until it is drawn. */
const shape = (img: Locator): Promise<number> => img.evaluate((el: HTMLImageElement) => (el.complete && el.naturalHeight ? el.naturalWidth / el.naturalHeight : 0));

/** The frame, in fractions of the picture: left, top, width, height. */
async function frame(page: Page): Promise<{ x: number; y: number; w: number; h: number }> {
  const stage = (await page.locator('#crop-stage').boundingBox())!;
  const box = (await page.locator('#crop-frame').boundingBox())!;
  return { x: (box.x - stage.x) / stage.width, y: (box.y - stage.y) / stage.height, w: box.width / stage.width, h: box.height / stage.height };
}

/** Start an "other" pass with the picture as its photo, and wait for the photo to be in the form. */
async function startWithPhoto(page: Page, file: string): Promise<void> {
  await page.click('#add-open');
  await page.check('input[name="kind"][value="other"]');
  await page.fill('#f-name', 'Zoo');
  await page.setInputFiles('#f-photo-file', file);
  await expect.poll(() => shape(page.locator('#f-photo-preview'))).toBeCloseTo(1.5, 1);
}

/** Open the crop screen from the form, and wait for the picture to be laid out in it. */
async function openCrop(page: Page): Promise<void> {
  await page.click('#f-photo-crop');
  await expect(page.locator('#crop-dialog')).toBeVisible();
  await expect(page.locator('#crop-stage')).toBeVisible();
  await expect.poll(async () => (await page.locator('#crop-stage').boundingBox())?.width ?? 0).toBeGreaterThan(100);
}

test('a photo can be cropped by dragging a corner, and the pass keeps the part chosen', async ({ page, context }, testInfo) => {
  const check = await failOnErrorsOrCsp(context);
  await page.reload(); // so the page is watched from its first script
  await expect(page.locator('#f-photo-crop')).toBeHidden(); // nothing to crop yet
  await startWithPhoto(page, await picture(page, testInfo, 'card.png'));
  await expect(page.locator('#f-photo-crop')).toBeVisible();

  await openCrop(page);
  // It starts with the whole picture in the frame, and the picture fits the screen at its own shape.
  const whole = await frame(page);
  expect(whole.x).toBeCloseTo(0, 2);
  expect(whole.w).toBeCloseTo(1, 2);
  expect(whole.h).toBeCloseTo(1, 2);
  await expect(page.locator('#crop-reset')).toBeDisabled();
  const stage = (await page.locator('#crop-stage').boundingBox())!;
  expect(stage.width / stage.height).toBeCloseTo(1.5, 1);
  const view = page.viewportSize()!;
  expect(stage.x).toBeGreaterThanOrEqual(0);
  expect(stage.x + stage.width).toBeLessThanOrEqual(view.width);

  // Drag the top left corner to the middle of the top edge: the right half is kept.
  const handle = (await page.locator('.crop-handle.nw').boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(stage.x + stage.width / 4, stage.y + 10, { steps: 4 });
  await page.mouse.move(stage.x + stage.width / 2, stage.y, { steps: 4 });
  await page.mouse.up();
  const half = await frame(page);
  expect(half.x).toBeCloseTo(0.5, 1);
  expect(half.w).toBeCloseTo(0.5, 1);
  expect(half.y).toBeCloseTo(0, 1);
  await expect(page.locator('#crop-live')).toContainText('Keeping 50% of the width and 100% of the height.');
  await expect(page.locator('#crop-reset')).toBeEnabled();

  await page.click('#crop-apply');
  await expect(page.locator('#crop-dialog')).toBeHidden();
  await expect(page.locator('#pass-dialog')).toBeVisible();
  // Half of a picture three by two is three by four.
  await expect.poll(() => shape(page.locator('#f-photo-preview'))).toBeCloseTo(0.75, 1);

  await page.click('#pass-save');
  await expect(page.locator('#photo-open')).toBeVisible();
  await expect.poll(() => shape(page.locator('#photo-img'))).toBeCloseTo(0.75, 1);
  check();
});

test('the corners move with the arrow keys, and what is kept is said aloud', async ({ page }, testInfo) => {
  await startWithPhoto(page, await picture(page, testInfo, 'card.png'));
  await openCrop(page);

  await page.locator('.crop-handle.se').focus();
  await expect(page.locator('.crop-handle.se')).toHaveAccessibleName('Bottom right corner. Use the arrow keys to move it.');
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowLeft'); // five small steps: 10%
  await page.keyboard.press('Shift+ArrowUp'); // one big step: 10%
  await page.keyboard.press('Shift+ArrowUp');
  let part = await frame(page);
  expect(part.w).toBeCloseTo(0.9, 2);
  expect(part.h).toBeCloseTo(0.8, 2);
  await expect(page.locator('#crop-live')).toHaveText('Keeping 90% of the width and 80% of the height.');

  // A corner stops at the picture's edge, and before the part gets too small to be anything.
  await page.locator('.crop-handle.nw').focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowUp');
  part = await frame(page);
  expect(part.x).toBeCloseTo(0, 2);
  expect(part.y).toBeCloseTo(0, 2);
  for (let i = 0; i < 12; i++) await page.keyboard.press('Shift+ArrowRight');
  part = await frame(page);
  expect(part.w).toBeCloseTo(0.05, 2);
  expect(part.x + part.w).toBeCloseTo(0.9, 2);

  await page.click('#crop-reset');
  part = await frame(page);
  expect(part.w).toBeCloseTo(1, 2);
  expect(part.h).toBeCloseTo(1, 2);
  await expect(page.locator('#crop-live')).toHaveText('Keeping the whole photo.');
});

test('a tap on the photo brings the nearest corner there, and the frame can be dragged to move it', async ({ page }, testInfo) => {
  await startWithPhoto(page, await picture(page, testInfo, 'card.png'));
  await openCrop(page);
  const stage = (await page.locator('#crop-stage').boundingBox())!;
  const at = (x: number, y: number) => [stage.x + stage.width * x, stage.y + stage.height * y] as const;

  // Without dragging at all: two taps choose a part.
  await page.mouse.click(...at(0.2, 0.25));
  await page.mouse.click(...at(0.7, 0.75));
  let part = await frame(page);
  expect(part.x).toBeCloseTo(0.2, 1);
  expect(part.y).toBeCloseTo(0.25, 1);
  expect(part.w).toBeCloseTo(0.5, 1);
  expect(part.h).toBeCloseTo(0.5, 1);

  // Dragging inside the frame moves it, as far as the picture's edge, and keeps its size.
  await page.mouse.move(...at(0.45, 0.5));
  await page.mouse.down();
  await page.mouse.move(...at(0.6, 0.5), { steps: 3 });
  await page.mouse.move(...at(1.4, 0.4), { steps: 3 });
  await page.mouse.up();
  part = await frame(page);
  expect(part.x).toBeCloseTo(0.5, 1);
  expect(part.y).toBeCloseTo(0.15, 1);
  expect(part.w).toBeCloseTo(0.5, 1);
  expect(part.h).toBeCloseTo(0.5, 1);
});

test('backing out of cropping changes nothing, and cropping again starts from the whole picture', async ({ page }, testInfo) => {
  await startWithPhoto(page, await picture(page, testInfo, 'card.png'));
  const before = await page.locator('#f-photo-preview').getAttribute('src');

  // Cancel, and Escape, both leave the photo as it was.
  await openCrop(page);
  await page.locator('.crop-handle.se').focus();
  await page.keyboard.press('Shift+ArrowLeft');
  await page.click('#crop-cancel');
  await expect(page.locator('#crop-dialog')).toBeHidden();
  await openCrop(page);
  expect((await frame(page)).w).toBeCloseTo(1, 2); // the frame that was backed out of is forgotten
  await page.locator('.crop-handle.se').focus();
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Escape');
  await expect(page.locator('#crop-dialog')).toBeHidden();
  await expect(page.locator('#pass-dialog')).toBeVisible();
  expect(await page.locator('#f-photo-preview').getAttribute('src')).toBe(before);
  // "Use this part" with nothing cut away is no change either.
  await openCrop(page);
  await page.click('#crop-apply');
  expect(await page.locator('#f-photo-preview').getAttribute('src')).toBe(before);

  // Crop to the left half.
  await openCrop(page);
  await page.locator('.crop-handle.se').focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowLeft');
  await page.click('#crop-apply');
  await expect.poll(() => shape(page.locator('#f-photo-preview'))).toBeCloseTo(0.75, 1);

  // Cropping again shows the picture as it was chosen, with the frame where it was left: the
  // part cut away can be had back.
  await openCrop(page);
  const again = await frame(page);
  expect(again.w).toBeCloseTo(0.5, 2);
  const stage = (await page.locator('#crop-stage').boundingBox())!;
  expect(stage.width / stage.height).toBeCloseTo(1.5, 1);
  await page.click('#crop-reset');
  await page.click('#crop-apply');
  await expect.poll(() => shape(page.locator('#f-photo-preview'))).toBeCloseTo(1.5, 1);
});

test('the photo of a pass that is already saved can be cropped, and the pass gets the new one', async ({ page }, testInfo) => {
  await startWithPhoto(page, await picture(page, testInfo, 'card.png'));
  await page.click('#pass-save');
  await expect(page.locator('#photo-open')).toBeVisible();
  await expect.poll(() => shape(page.locator('#photo-img'))).toBeCloseTo(1.5, 1);
  const first = (await storedPasses(page))[0].photo;

  await page.click('#edit');
  await expect(page.locator('#f-photo-crop')).toBeVisible();
  await openCrop(page);
  await page.locator('.crop-handle.se').focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowUp'); // the top half
  await page.click('#crop-apply');
  await expect.poll(() => shape(page.locator('#f-photo-preview'))).toBeCloseTo(3, 1);
  await page.click('#pass-save');
  await expect(page.locator('#pass-dialog')).toBeHidden();

  await expect.poll(() => shape(page.locator('#photo-img'))).toBeCloseTo(3, 1);
  const second = (await storedPasses(page))[0].photo;
  expect(second).toBeTruthy();
  expect(second).not.toBe(first);
});

test('the crop screen fits a narrow phone, with its buttons in reach', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 560 });
  await startWithPhoto(page, await picture(page, testInfo, 'card.png'));
  await openCrop(page);
  const view = page.viewportSize()!;
  for (const id of ['#crop-stage', '#crop-cancel', '#crop-reset', '#crop-apply', '.crop-handle.nw', '.crop-handle.se']) {
    const box = (await page.locator(id).boundingBox())!;
    expect(box.x, id).toBeGreaterThanOrEqual(0);
    expect(box.y, id).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, id).toBeLessThanOrEqual(view.width);
    expect(box.y + box.height, id).toBeLessThanOrEqual(view.height);
  }
  // Each corner is big enough for a thumb.
  const handle = (await page.locator('.crop-handle.nw').boundingBox())!;
  expect(handle.width).toBeGreaterThanOrEqual(44);
  expect(handle.height).toBeGreaterThanOrEqual(44);
});
