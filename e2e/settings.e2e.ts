import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { addPass, CAR, freshApp, remaining, storedPasses, WALK } from './helpers';

const WSF = 'https://wave2go.wsdot.com/webstore/landingpage?cg=21&c=76';

test.beforeEach(async ({ page, context }) => {
  // Never load the real WSF site from a test.
  await context.route(/wave2go\.wsdot\.com|example\.com/, (route) => route.fulfill({ contentType: 'text/html', body: '<title>stub</title>' }));
  await freshApp(page);
});

test('the list links to the WSF store', async ({ page, context }) => {
  await expect(page.locator('#buy-link')).toHaveAttribute('href', WSF);
  const [popup] = await Promise.all([context.waitForEvent('page'), page.click('#buy-link')]);
  expect(popup.url()).toBe(WSF);
});

test('“Check on WSF” copies the pass number and opens the store', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await addPass(page, { number: CAR });
  const [popup] = await Promise.all([context.waitForEvent('page'), page.click('#check')]);
  expect(popup.url()).toBe(WSF);
  await page.bringToFront();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(CAR);
  await expect(page.locator('#toast')).toContainText('Pass number copied');
});

test('tapping the number copies it', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await addPass(page, { number: CAR });
  await page.click('#number');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(CAR);
});

test('the store link can be changed, and reset', async ({ page }) => {
  await page.click('#settings-open');
  await expect(page.locator('#wsf-url')).toHaveValue(WSF);
  await page.fill('#wsf-url', 'https://example.com/ferry');
  await page.click('#settings-dialog button:has-text("Done")');
  await expect(page.locator('#buy-link')).toHaveAttribute('href', 'https://example.com/ferry');
  await page.reload();
  await expect(page.locator('#buy-link')).toHaveAttribute('href', 'https://example.com/ferry');

  await page.click('#settings-open');
  await page.fill('#wsf-url', 'javascript:alert(1)'); // not a web link: falls back to the default
  await page.click('#settings-dialog button:has-text("Done")');
  await expect(page.locator('#buy-link')).toHaveAttribute('href', WSF);
});

test('a backup restores passes, counts and history on an empty device', async ({ page }, testInfo) => {
  await addPass(page, { number: CAR, name: 'Car' });
  await page.click('#use');
  await addPass(page, { number: WALK, kind: 'passenger', name: 'Walk-ons' });
  await page.click('#back');

  await page.click('#settings-open');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export')]);
  expect(download.suggestedFilename()).toMatch(/^ferry-passes-\d{4}-\d{2}-\d{2}\.json$/);
  const path = testInfo.outputPath('backup.json');
  await download.saveAs(path);
  const backup = JSON.parse(readFileSync(path, 'utf8'));
  expect(backup.app).toBe('wsf-pass-manager');
  expect(backup.passes).toHaveLength(2);

  await freshApp(page);
  await expect(page.locator('#empty')).toBeVisible();
  await page.click('#settings-open');
  await page.setInputFiles('#backup-file', path);
  await expect(page.locator('#toast')).toContainText('Backup restored: 2 added.');
  await expect(page.locator('.pass-card-name')).toHaveText(['Car', 'Walk-ons']);
  await expect(page.locator('.pass-card-count strong')).toHaveText(['19', '10']);

  // Restoring the same file again changes nothing.
  await page.click('#settings-open');
  await page.setInputFiles('#backup-file', path);
  await expect(page.locator('#toast')).toContainText('Nothing new in that backup.');
  expect(await storedPasses(page)).toHaveLength(2);

  await page.locator('.pass-card', { hasText: 'Car' }).click();
  await expect(remaining(page)).toHaveText('19 rides');
  await expect(page.locator('#log li')).toHaveCount(1);
});

// (Plain ASCII title: it names the output folder, and Chromium can't read files from some non-ASCII paths.)
test('a file that is not a backup is refused', async ({ page }, testInfo) => {
  const path = testInfo.outputPath('other.json');
  (await import('node:fs')).writeFileSync(path, '{"hello":"world"}');
  await page.click('#settings-open');
  await page.setInputFiles('#backup-file', path);
  await expect(page.locator('#toast')).toContainText('isn’t a Family Passes backup');
});
