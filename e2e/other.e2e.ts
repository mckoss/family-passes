import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import QRCode from 'qrcode';
import {
  addPass,
  CAR,
  closeFamily,
  failOnErrorsOrCsp,
  familyPhone,
  freshApp,
  openFamily,
  otherPhone,
  remaining,
  scanShownCode,
  startFamily,
  storedPasses,
  synced,
} from './helpers';

test.beforeEach(async ({ page }) => {
  await freshApp(page);
});

/**
 * A picture of a made-up membership card, as a phone's camera would take it: large, with the
 * card's QR code on it when `code` is given. Returns the file's path.
 */
async function cardPhoto(page: Page, testInfo: TestInfo, name: string, code?: string): Promise<string> {
  const qr = code ? await QRCode.toDataURL(code, { width: 420, margin: 3 }) : '';
  const shot = await page.context().newPage();
  await shot.setViewportSize({ width: 1800, height: 1200 });
  await shot.setContent(`<!doctype html><body style="margin:0;height:100vh;display:grid;place-items:center;background:linear-gradient(120deg,#245,#a63)">
    <div style="width:1300px;height:800px;border-radius:48px;background:#fdfdf8;font-family:Arial,sans-serif;padding:70px;box-sizing:border-box;display:flex;gap:60px">
      <div style="flex:1"><h1 style="font-size:84px;margin:0 0 30px">City Zoo</h1><p style="font-size:44px">Family membership</p><p style="font-size:44px">Member since 2021</p></div>
      ${qr ? `<img src="${qr}" width="420" height="420">` : ''}
    </div></body>`);
  const path = testInfo.outputPath(name);
  await shot.screenshot({ path });
  await shot.close();
  return path;
}

/** The photos kept on this phone: their IDs, sizes and first bytes. */
function storedPhotos(page: Page): Promise<{ id: string; size: number; head: number[] }[]> {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('family-passes');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const all = open.result.transaction('photos').objectStore('photos').getAll();
          all.onerror = () => reject(all.error);
          all.onsuccess = () => {
            open.result.close();
            resolve(
              (all.result as { id: string; bytes: ArrayBuffer }[]).map((row) => ({
                id: row.id,
                size: row.bytes.byteLength,
                head: [...new Uint8Array(row.bytes.slice(0, 3))],
              })),
            );
          };
        };
      }),
  );
}

/** Whether the pass view's photo has really been drawn. */
const photoDrawn = (page: Page) => page.locator('#photo-img').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0);

test('a pass with no number and no count is kept with its notes, and nothing about rides is shown', async ({ page }) => {
  await page.click('#add-open');
  await page.check('input[name="kind"][value="other"]');
  await expect(page.locator('#f-number-label')).toHaveText('Number or code (optional)');
  await expect(page.locator('#f-total')).toHaveValue('');
  await expect(page.locator('#f-remaining-field')).toBeHidden();
  await expect(page.locator('#f-order-field')).toBeHidden();
  await page.fill('#f-name', 'Library card');
  await page.fill('#f-notes', 'Card holder: Debbie\nBranch: Clinton');
  await page.click('#pass-save');
  await expect(page.locator('#toast')).toContainText('Pass saved.');

  await expect(page.locator('#pass-name')).toHaveText('Library card');
  await expect(page.locator('#notes')).toHaveText('Card holder: Debbie\nBranch: Clinton');
  for (const id of ['qr-card', 'remaining-line', 'use-row', 'check', 'check-hint', 'fix-count', 'log-empty', 'photo-open']) {
    await expect(page.locator(`#${id}`), id).toBeHidden();
  }
  await expect(page.locator('#log-added')).toContainText('Mike added this pass');

  await page.click('#back');
  await expect(page.locator('.pass-card-meta')).toHaveText('Other pass · No expiration date set');
  await expect(page.locator('.pass-card-count')).toHaveCount(0);

  const [stored] = await storedPasses(page);
  expect(stored).toMatchObject({ kind: 'other', total: 0, name: 'Library card', notes: 'Card holder: Debbie\nBranch: Clinton', events: [] });
  expect(stored.number).toMatch(/^nocode-/);

  // The made-up number that files the pass is never shown, in the form either.
  await page.reload();
  await page.locator('.pass-card').click();
  await page.click('#edit');
  await expect(page.locator('#f-number')).toHaveValue('');
  await expect(page.locator('input[name="kind"][value="other"]')).toBeChecked();
  await expect(page.locator('#f-notes')).toHaveValue('Card holder: Debbie\nBranch: Clinton');
});

test('a ferry pass still needs its number', async ({ page }) => {
  await page.click('#add-open');
  await page.check('input[name="kind"][value="other"]');
  await page.check('input[name="kind"][value="vehicle"]');
  await expect(page.locator('#f-number-label')).toHaveText('Pass number');
  await expect(page.locator('#f-total')).toHaveValue('20');
  await page.click('#pass-save');
  await expect(page.locator('#pass-dialog')).toBeVisible();
  expect(await storedPasses(page)).toHaveLength(0);
});

test('a punch card counts its uses down, with its code shown', async ({ page }) => {
  await addPass(page, { number: 'SWIM-10-7731', kind: 'other', name: 'Pool punch card', total: 10 });
  expect(await scanShownCode(page)).toBe('SWIM-10-7731');
  await expect(remaining(page)).toHaveText('10 uses');
  await expect(page.locator('#log-empty')).toHaveText('No uses yet. They are listed here with who recorded them and when.');
  await expect(page.locator('#stepper')).toBeHidden();
  await page.click('#use');
  await expect(page.locator('#use-status')).toContainText('Recorded. 9 uses left.');
  await expect(remaining(page)).toHaveText('9 uses');
  await expect(page.locator('#log li')).toHaveText(/Mike recorded 1 use/);
  await page.click('#fix-count');
  await expect(page.locator('#count-dialog-text')).toHaveText('Set the uses left to what the pass really has.');
  await page.fill('#count-input', '1');
  await page.click('#count-dialog button[value="save"]');
  await page.click('#use');
  await expect(page.locator('#notice')).toHaveText('No uses left on this pass.');
  await expect(page.locator('#use')).toBeDisabled();
  await page.click('#back');
  await expect(page.locator('.pass-card .chip')).toHaveText('No uses left');
  await expect(page.locator('.pass-card-count')).toHaveText('0uses left');
});

test('a photo is made small, kept on the phone, shown on the pass and opens full screen', async ({ page, context }, testInfo) => {
  const check = await failOnErrorsOrCsp(context);
  const file = await cardPhoto(page, testInfo, 'card.png', 'ZOO-554-0098');
  expect(readFileSync(file).length).toBeGreaterThan(20_000);

  await page.click('#add-open');
  await page.check('input[name="kind"][value="other"]');
  await page.fill('#f-name', 'Zoo');
  await page.setInputFiles('#f-photo-file', file);
  await expect(page.locator('#f-photo-preview')).toBeVisible();
  await expect(page.locator('#f-photo-add')).toHaveText('Change photo');
  // The card's own QR code was on the photo: the number is filled in from it.
  await expect(page.locator('#f-number')).toHaveValue('ZOO-554-0098');
  await expect(page.locator('#f-photo-status')).toContainText('Found a QR code in the photo');
  await page.click('#pass-save');
  await expect(page.locator('#pass-dialog')).toBeHidden();

  await expect(page.locator('#photo-open')).toBeVisible();
  await expect.poll(() => photoDrawn(page)).toBe(true);
  expect(await scanShownCode(page)).toBe('ZOO-554-0098');

  // What is kept is a JPEG this app made, within its size limit.
  const photos = await storedPhotos(page);
  expect(photos).toHaveLength(1);
  expect(photos[0].head).toEqual([0xff, 0xd8, 0xff]);
  expect(photos[0].size).toBeLessThanOrEqual(300_000);
  expect((await storedPasses(page))[0].photo).toBe(photos[0].id);

  await page.click('#photo-open');
  await expect(page.locator('#photo-dialog')).toBeVisible();
  const box = await page.locator('#photo-full').boundingBox();
  const view = page.viewportSize()!;
  expect(box!.width).toBeGreaterThan(view.width * 0.95);
  await page.locator('#photo-full').click();
  await expect(page.locator('#photo-dialog')).toBeHidden();

  // Still there after the app is opened again.
  await page.reload();
  await expect(page.locator('#photo-open')).toBeVisible();
  await expect.poll(() => photoDrawn(page)).toBe(true);

  // Removed in the form, it leaves the pass.
  await page.click('#edit');
  await expect(page.locator('#f-photo-preview')).toBeVisible();
  await page.click('#f-photo-remove');
  await expect(page.locator('#f-photo-preview')).toBeHidden();
  await page.click('#pass-save');
  await expect(page.locator('#photo-open')).toBeHidden();
  expect((await storedPasses(page))[0]).not.toHaveProperty('photo');
  check();
});

test('a file that is not a picture is refused as a photo, and the pass can still be saved', async ({ page }, testInfo) => {
  const path = testInfo.outputPath('notes.txt');
  writeFileSync(path, 'not a picture');
  await page.click('#add-open');
  await page.check('input[name="kind"][value="other"]');
  await page.fill('#f-name', 'Gym');
  await page.setInputFiles('#f-photo-file', path);
  await expect(page.locator('#f-photo-status')).toHaveText('That file isn’t a picture this phone can read.');
  await expect(page.locator('#f-photo-preview')).toBeHidden();
  await page.click('#pass-save');
  await expect(page.locator('#pass-name')).toHaveText('Gym');
});

test('in a family, the photo and notes of a pass reach the other phone, and the server holds the photo only encrypted', async ({ page, browser, context }, testInfo) => {
  const check = await failOnErrorsOrCsp(context);
  const file = await cardPhoto(page, testInfo, 'card.png');
  await page.click('#add-open');
  await page.check('input[name="kind"][value="other"]');
  await page.fill('#f-name', 'Zoo');
  await page.fill('#f-notes', 'Family level');
  await page.setInputFiles('#f-photo-file', file);
  await expect(page.locator('#f-photo-preview')).toBeVisible();
  await page.click('#pass-save');
  await expect(page.locator('#photo-open')).toBeVisible();
  await page.click('#back');
  await startFamily(page);
  await synced(page);

  const debbie = await familyPhone(page, browser, testInfo, 'Debbie');
  await debbie.locator('.pass-card', { hasText: 'Zoo' }).click();
  await expect(debbie.locator('#notes')).toHaveText('Family level');
  await expect(debbie.locator('#photo-open')).toBeVisible();
  await expect.poll(() => photoDrawn(debbie)).toBe(true);
  // The same picture, byte for byte.
  expect(await storedPhotos(debbie)).toEqual(await storedPhotos(page));

  // What the server holds under the photo's ID is not a picture.
  const held = await page.evaluate(async () => {
    const { channel, token } = JSON.parse(localStorage.getItem('family.v1')!);
    const headers = { authorization: `Bearer ${token}` };
    const list = await (await fetch(`/api/families/${channel}/blobs`, { headers })).json();
    const bytes = new Uint8Array(await (await fetch(`/api/families/${channel}/blobs/${list.blobs[0].id}`, { headers })).arrayBuffer());
    return { list, head: [...bytes.slice(0, 3)], size: bytes.length };
  });
  const [photo] = await storedPhotos(page);
  expect(held.list.blobs).toEqual([{ id: photo.id, size: photo.size + 29 }]);
  expect(held.head[0]).toBe(1);
  expect(held.head).not.toEqual([0xff, 0xd8, 0xff]);
  expect(held.list.limit).toBe(25 * 1024 * 1024);

  // The Family page says how much of the family's room is used.
  await debbie.click('#back');
  await openFamily(debbie);
  await expect(debbie.locator('#family-storage')).toHaveText(/^Storage: \d+(\.\d)? MB of 25 MB used/);
  await closeFamily(debbie);

  // Deleted on one phone, the pass and its photo leave the other, and the server.
  await debbie.locator('.pass-card', { hasText: 'Zoo' }).click();
  await debbie.click('#edit');
  await debbie.click('#pass-delete');
  await expect(debbie.locator('#delete-what')).toContainText('with its photo');
  await debbie.click('#delete-dialog button[value="delete"]');
  await expect(debbie.locator('#empty')).toBeVisible();
  await debbie.waitForURL(/#\/$/);
  await synced(debbie);
  await synced(page);
  await expect(page.locator('#empty')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const { channel, token } = JSON.parse(localStorage.getItem('family.v1')!);
        const list = await (await fetch(`/api/families/${channel}/blobs`, { headers: { authorization: `Bearer ${token}` } })).json();
        return list.blobs.length;
      }),
    )
    .toBe(0);
  check();
});

test('a photo added on a phone that joins later is shared with the family too', async ({ page, browser }, testInfo) => {
  await addPass(page, { number: CAR, name: 'Car' });
  await page.click('#back');
  await startFamily(page);
  const debbie = await familyPhone(page, browser, testInfo, 'Debbie');
  const file = await cardPhoto(debbie, testInfo, 'card.png');
  await debbie.locator('.pass-card', { hasText: 'Car' }).click();
  await debbie.click('#edit');
  await debbie.setInputFiles('#f-photo-file', file);
  await expect(debbie.locator('#f-photo-preview')).toBeVisible();
  await debbie.click('#pass-save');
  await expect(debbie.locator('#photo-open')).toBeVisible();
  await debbie.click('#back');
  await synced(debbie);

  await synced(page);
  await page.locator('.pass-card', { hasText: 'Car' }).click();
  await expect(page.locator('#photo-open')).toBeVisible();
  // A ferry pass keeps its code and its rides with a photo beside them.
  expect(await scanShownCode(page)).toBe(CAR);
  await expect(remaining(page)).toHaveText('20 rides');
});

test('a backup carries photos to another phone', async ({ page, browser }, testInfo) => {
  const file = await cardPhoto(page, testInfo, 'card.png');
  await page.click('#add-open');
  await page.check('input[name="kind"][value="other"]');
  await page.fill('#f-name', 'Zoo');
  await page.setInputFiles('#f-photo-file', file);
  await expect(page.locator('#f-photo-preview')).toBeVisible();
  await page.click('#pass-save');
  await expect(page.locator('#photo-open')).toBeVisible();
  await page.click('#back');
  await page.click('#settings-open');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export')]);
  const path = testInfo.outputPath('backup.json');
  await download.saveAs(path);
  const backup = JSON.parse(readFileSync(path, 'utf8'));
  expect(Object.keys(backup.photos)).toEqual([backup.passes[0].photo]);

  const other = await otherPhone(browser, testInfo, 'Debbie');
  await other.click('#settings-open');
  await other.setInputFiles('#backup-file', path);
  await expect(other.locator('#toast')).toContainText('Backup restored: 1 added.');
  await other.locator('.pass-card', { hasText: 'Zoo' }).click();
  await expect(other.locator('#photo-open')).toBeVisible();
  expect(await storedPhotos(other)).toEqual(await storedPhotos(page));
});

// (Plain ASCII titles where a test picks a file: the title names the output folder, and Chromium can't read files from some non-ASCII paths.)
test('a phone-to-phone link carries a pass that is not a ferry pass, and says its photo did not come', async ({ page, browser, context }, testInfo) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const file = await cardPhoto(page, testInfo, 'card.png');
  await page.click('#add-open');
  await page.check('input[name="kind"][value="other"]');
  await page.fill('#f-name', 'Zoo');
  await page.fill('#f-notes', 'Family level');
  await page.setInputFiles('#f-photo-file', file);
  await expect(page.locator('#f-photo-preview')).toBeVisible();
  await page.click('#pass-save');
  await expect(page.locator('#photo-open')).toBeVisible();
  await page.click('#back');
  await page.click('#sync-open');
  await expect(page.locator('#sync-what')).toContainText('Photos aren’t in the code');
  await page.evaluate(() => Object.defineProperty(navigator, 'share', { value: undefined }));
  await page.click('#sync-link');
  await expect(page.locator('#sync-status')).toContainText('Link copied');
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toContain('#sync=2.1.1~');

  const other = await otherPhone(browser, testInfo, 'Debbie');
  await other.goto(link);
  await expect(other.locator('#receive-list li')).toHaveText('Zoonew on this phone');
  await other.click('#receive-dialog button[value="accept"]');
  await other.locator('.pass-card', { hasText: 'Zoo' }).click();
  await expect(other.locator('#notes')).toHaveText('Family level');
  await expect(other.locator('#photo-open')).toBeHidden();
  await expect(other.locator('#photo-missing')).toHaveText('This pass has a photo, but the picture isn’t on this phone.');
});

// (Plain ASCII title: the test picks a file.)
test('a forgotten PIN erases the photos too', async ({ page, context }, testInfo) => {
  const check = await failOnErrorsOrCsp(context);
  const file = await cardPhoto(page, testInfo, 'card.png');
  await page.click('#add-open');
  await page.check('input[name="kind"][value="other"]');
  await page.fill('#f-name', 'Zoo');
  await page.setInputFiles('#f-photo-file', file);
  await expect(page.locator('#f-photo-preview')).toBeVisible();
  await page.click('#pass-save');
  await expect(page.locator('#photo-open')).toBeVisible();
  expect(await storedPhotos(page)).toHaveLength(1);
  await page.click('#back');

  await page.click('#settings-open');
  await page.click('#pin-set');
  await page.fill('#pin-new', '4821');
  await page.fill('#pin-again', '4821');
  await page.click('#pin-save');
  await expect(page.locator('#pin-dialog')).toBeHidden();

  // Locked, neither the pass nor its photo can be seen.
  await page.reload();
  await expect(page.locator('#lock-dialog')).toBeVisible();
  await expect(page.locator('#photo-open')).toBeHidden();
  await expect(page.locator('.pass-card')).toHaveCount(0);

  await page.click('#lock-forgot-open');
  await page.click('#lock-erase');
  await expect(page.locator('#name-dialog')).toBeVisible();
  expect(await page.evaluate(() => localStorage.length)).toBe(0);
  expect(await storedPhotos(page)).toEqual([]);
  check();
});
