import { expect, test } from '@playwright/test';
import { addPass, CAR, failOnPageErrors, passScreenshot, remaining, scanShownCode, WALK, walletFile } from './helpers';

// These tests need the real service worker.
test.use({ serviceWorkers: 'allow' });

async function appReadyOffline(page: import('@playwright/test').Page): Promise<void> {
  await page.goto('./');
  await page.evaluate(() => localStorage.setItem('wsf.settings.v1', JSON.stringify({ user: 'Mike' })));
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  // The worker has taken the page's requests once it controls the page.
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
}

test('the app is installable', async ({ page }) => {
  await page.goto('./');
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  const manifest = await (await page.request.get(new URL(href!, page.url()).href)).json();
  expect(manifest).toMatchObject({ name: 'WSF Pass Manager', short_name: 'Ferry Passes', display: 'standalone' });
  expect(manifest.icons.map((i: { sizes: string }) => i.sizes)).toEqual(expect.arrayContaining(['192x192', '512x512']));
});

test('saved passes open, show their code and count rides with no network', async ({ page, context }) => {
  const check = failOnPageErrors(page);
  await appReadyOffline(page);
  await addPass(page, { number: CAR, name: 'Car' });

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#pass-name')).toHaveText('Car');
  expect(await scanShownCode(page)).toBe(CAR);
  await expect(page.locator('#offline-status')).toContainText('Offline');

  await page.click('#use');
  await expect(remaining(page)).toHaveText('19 rides');
  await page.reload();
  await expect(remaining(page)).toHaveText('19 rides');

  // A new pass can still be added by number while offline.
  await addPass(page, { number: WALK, kind: 'passenger', name: 'Walk-ons' });
  expect(await scanShownCode(page)).toBe(WALK);
  check();
});

// Unlike a screenshot, a wallet file needs no text recognition, so nothing has to be downloaded first.
test('an Apple Wallet file can be read offline on a phone that has never been online with it', async ({ page, context }) => {
  await appReadyOffline(page);
  await context.setOffline(true);
  await page.reload();
  await page.click('#add-open');
  await page.setInputFiles('#image-file', await walletFile({ number: WALK, title: 'Mu-Cl Adult Passenger 10 Ride', expires: '04/03/27' }));
  await expect(page.locator('#import-status')).toContainText('Read the pass from the Apple Wallet file');
  await page.click('#pass-save');
  await expect(remaining(page)).toHaveText('10 rides');
  expect(await scanShownCode(page)).toBe(WALK);
});

test('reading a pass from an image works offline once it has been used online', async ({ page, context }, testInfo) => {
  await appReadyOffline(page);
  const shot = await passScreenshot(page, testInfo, 'car.png', { number: CAR, title: 'Vehicle 20 Ride', expires: '02/20/27' });
  await page.click('#add-open');
  await page.setInputFiles('#image-file', shot);
  await expect(page.locator('#import-status')).toContainText('Read the pass from the image', { timeout: 20_000 });
  await page.click('#pass-cancel');
  await page.click('#pass-discard');

  await context.setOffline(true);
  await page.reload();
  await page.click('#add-open');
  await page.setInputFiles('#image-file', shot);
  await expect(page.locator('#import-status')).toContainText('Read the pass from the image', { timeout: 20_000 });
  await expect(page.locator('#f-expires')).toHaveValue('2027-02-20');
});

test('offline before the text reader was ever used, the QR code is still read', async ({ page, context }, testInfo) => {
  await appReadyOffline(page);
  const shot = await passScreenshot(page, testInfo, 'car.png', { number: CAR, title: 'Vehicle 20 Ride', expires: '02/20/27' });
  await context.setOffline(true);
  await page.reload();
  await page.click('#add-open');
  await page.setInputFiles('#image-file', shot);
  await expect(page.locator('#import-status')).toContainText('The text couldn’t be read while offline', { timeout: 20_000 });
  await expect(page.locator('#f-number')).toHaveValue(CAR);
});
