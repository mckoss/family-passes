import { expect, test } from '@playwright/test';
import { CAR, failOnErrorsOrCsp, freshApp, passScreenshot, remaining, scanShownCode, WALK, walletFile } from './helpers';
import { makeZip } from '../src/zipfixture';

test.beforeEach(async ({ page }) => {
  await freshApp(page);
});

test('a screenshot of a pass fills in the number, name, rides and expiration', async ({ page, context }, testInfo) => {
  // Reading an image runs WebAssembly in a worker: none of it may trip the Content-Security-Policy.
  const check = await failOnErrorsOrCsp(context);
  await page.reload(); // so the page is watched from its first script
  const shot = await passScreenshot(page, testInfo, 'car.png', {
    number: CAR,
    title: 'Mu-Cl Vehicle U22&#39;<br>20 Ride',
    expires: '02/20/27',
  });
  await page.click('#add-open');
  await page.setInputFiles('#image-file', shot);
  await expect(page.locator('#import-status')).toContainText('Read the pass from the image', { timeout: 20_000 });

  await expect(page.locator('#f-number')).toHaveValue(CAR);
  await expect(page.locator('input[name="kind"][value="vehicle"]')).toBeChecked();
  await expect(page.locator('#f-name')).toHaveValue(/Vehicle U22.* 20 Ride/);
  await expect(page.locator('#f-total')).toHaveValue('20');
  await expect(page.locator('#f-remaining')).toHaveValue('20');
  await expect(page.locator('#f-expires')).toHaveValue('2027-02-20');
  await expect(page.locator('#f-order')).toHaveValue('20261023-12345678');

  await page.click('#pass-save');
  await expect(remaining(page)).toHaveText('20 rides');
  expect(await scanShownCode(page)).toBe(CAR);
  check();
});

test('a passenger pass screenshot is recognized as one, with 10 rides', async ({ page }, testInfo) => {
  const shot = await passScreenshot(page, testInfo, 'walk.png', { number: WALK, title: 'Mu-Cl Adult<br>10 Ride', expires: '01/05/27' });
  await page.click('#add-open');
  await page.setInputFiles('#image-file', shot);
  await expect(page.locator('#import-status')).toContainText('Read the pass from the image', { timeout: 20_000 });
  await expect(page.locator('#f-number')).toHaveValue(WALK);
  await expect(page.locator('input[name="kind"][value="passenger"]')).toBeChecked();
  await expect(page.locator('#f-total')).toHaveValue('10');
  await expect(page.locator('#f-expires')).toHaveValue('2027-01-05');
});

test('pasting a screenshot on the list opens the form and reads it', async ({ page }, testInfo) => {
  const shot = await passScreenshot(page, testInfo, 'car.png', { number: CAR, title: 'Vehicle 20 Ride', expires: '02/20/27' });
  const bytes = [...(await import('node:fs')).readFileSync(shot)];
  await page.evaluate((data) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(data)], 'pass.png', { type: 'image/png' }));
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, bytes);
  await expect(page.locator('#pass-dialog')).toBeVisible();
  await expect(page.locator('#f-number')).toHaveValue(CAR, { timeout: 20_000 });
});

test('without a readable QR code the printed number is used, with a warning', async ({ page }, testInfo) => {
  const shot = await passScreenshot(page, testInfo, 'noqr.png', { number: CAR, title: 'Vehicle 20 Ride', expires: '02/20/27', noQr: true });
  await page.click('#add-open');
  await page.setInputFiles('#image-file', shot);
  await expect(page.locator('#import-status')).toContainText('Check it digit by digit', { timeout: 20_000 });
  await expect(page.locator('#import-status')).toHaveClass(/warn/);
  await expect(page.locator('#f-number')).toHaveValue(CAR);
});

test('an image with no pass in it says so and changes nothing', async ({ page }, testInfo) => {
  const blank = await page.context().newPage();
  await blank.setViewportSize({ width: 300, height: 300 });
  await blank.setContent('<body style="background:#8a7"></body>');
  const path = testInfo.outputPath('blank.png');
  await blank.screenshot({ path });
  await blank.close();

  await page.click('#add-open');
  await page.setInputFiles('#image-file', path);
  await expect(page.locator('#import-status')).toContainText('Couldn’t find a pass', { timeout: 20_000 });
  await expect(page.locator('#f-number')).toHaveValue('');
});

test('an Apple Wallet file fills in the whole form', async ({ page, context }) => {
  const check = await failOnErrorsOrCsp(context);
  await page.reload(); // so the page is watched from its first script
  await page.click('#add-open');
  await page.setInputFiles(
    '#wallet-file',
    await walletFile({ number: WALK, title: 'Mu-Cl Adult Passenger 10 Ride', expires: '04/03/27', order: '20261204-12345678' }),
  );
  await expect(page.locator('#import-status')).toContainText('Read the pass from the Apple Wallet file');

  await expect(page.locator('#f-number')).toHaveValue(WALK);
  await expect(page.locator('input[name="kind"][value="passenger"]')).toBeChecked();
  await expect(page.locator('#f-name')).toHaveValue('Mu-Cl Adult Passenger 10 Ride');
  await expect(page.locator('#f-total')).toHaveValue('10');
  await expect(page.locator('#f-remaining')).toHaveValue('10');
  await expect(page.locator('#f-expires')).toHaveValue('2027-04-03');
  await expect(page.locator('#f-order')).toHaveValue('20261204-12345678');

  await page.click('#pass-save');
  await expect(remaining(page)).toHaveText('10 rides');
  expect(await scanShownCode(page)).toBe(WALK);
  check();
});

test('a wallet file is recognized by its contents when its name and type say nothing', async ({ page }) => {
  // And whichever button it was chosen with: this one is the screenshot's.
  await page.click('#add-open');
  const file = await walletFile({ number: CAR, title: "Mu-Cl Vehicle U22' 20 Ride", expires: '02/20/27' });
  await page.setInputFiles('#image-file', { ...file, name: 'download', mimeType: 'application/octet-stream' });
  await expect(page.locator('#import-status')).toContainText('Read the pass from the Apple Wallet file');
  await expect(page.locator('#f-number')).toHaveValue(CAR);
  await expect(page.locator('input[name="kind"][value="vehicle"]')).toBeChecked();
  await expect(page.locator('#f-total')).toHaveValue('20');
});

test('a zip file that is not a wallet pass says so and changes nothing', async ({ page }) => {
  await page.click('#add-open');
  const buffer = Buffer.from(await makeZip({ 'notes.txt': 'not a pass' }));
  await page.setInputFiles('#wallet-file', { name: 'notes.pkpass', mimeType: 'application/vnd.apple.pkpass', buffer });
  await expect(page.locator('#import-status')).toContainText('isn’t an Apple Wallet pass');
  await expect(page.locator('#f-number')).toHaveValue('');
  await expect(page.locator('#f-total')).toHaveValue('20');
});

test('a wallet pass whose code is not a QR code is read, with a warning', async ({ page }) => {
  await page.click('#add-open');
  const pass = { description: 'Member card', barcodes: [{ format: 'PKBarcodeFormatCode128', message: 'ABC123' }] };
  const buffer = Buffer.from(await makeZip({ 'pass.json': JSON.stringify(pass) }));
  await page.setInputFiles('#wallet-file', { name: 'card.pkpass', mimeType: 'application/vnd.apple.pkpass', buffer });
  await expect(page.locator('#import-status')).toContainText('isn’t a QR code');
  await expect(page.locator('#f-number')).toHaveValue('ABC123');
  await expect(page.locator('#f-name')).toHaveValue('Member card');
});

test('the screenshot button asks for pictures alone, which is what opens a phone’s photo picker', async ({ page }) => {
  await page.click('#add-open');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#image-btn')]);
  expect(await chooser.element().getAttribute('id')).toBe('image-file');
  expect(await chooser.element().getAttribute('accept')).toBe('image/*');
});

test('the wallet-file button opens the picker in Downloads and asks for wallet files', async ({ page }) => {
  const file = await walletFile({ number: WALK, title: 'Mu-Cl Adult Passenger 10 Ride', expires: '04/03/27' });
  // The browser's own picker can't be driven from a test. Stand in for it, and keep what it was asked.
  await page.evaluate(
    ({ name, bytes }) => {
      const w = window as unknown as Record<string, unknown>;
      w.showOpenFilePicker = async (options: unknown) => {
        w.pickerAsked = options;
        return [{ getFile: async () => new File([new Uint8Array(bytes)], name) }];
      };
    },
    { name: file.name, bytes: [...file.buffer] },
  );
  await page.click('#add-open');
  await page.click('#wallet-btn');
  await expect(page.locator('#import-status')).toContainText('Read the pass from the Apple Wallet file');
  await expect(page.locator('#f-number')).toHaveValue(WALK);
  const asked = await page.evaluate(() => (window as unknown as { pickerAsked: { startIn: string; types: { accept: Record<string, string[]> }[] } }).pickerAsked);
  expect(asked.startIn).toBe('downloads');
  expect(asked.types[0].accept).toEqual({ 'application/vnd.apple.pkpass': ['.pkpass'] });
});

test('closing that picker without choosing changes nothing', async ({ page }) => {
  await page.evaluate(() => {
    (window as unknown as Record<string, unknown>).showOpenFilePicker = async () => {
      throw new DOMException('The user aborted a request.', 'AbortError');
    };
  });
  await page.click('#add-open');
  let opened = false;
  page.on('filechooser', () => (opened = true));
  await page.click('#wallet-btn');
  await page.click('#image-btn', { trial: true }); // the form is still there to use
  await expect(page.locator('#import-status')).toBeHidden();
  expect(opened).toBe(false);
});

test('where the browser has no such picker, or it refuses, the ordinary one is asked for wallet files', async ({ page }) => {
  await page.click('#add-open');
  for (const stub of ['missing', 'refuses'] as const) {
    await page.evaluate((kind) => {
      const value =
        kind === 'missing'
          ? undefined
          : async () => {
              throw new DOMException('Not allowed.', 'SecurityError');
            };
      Object.defineProperty(window, 'showOpenFilePicker', { value, configurable: true, writable: true });
    }, stub);
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#wallet-btn')]);
    expect(await chooser.element().getAttribute('id')).toBe('wallet-file');
    expect(await chooser.element().getAttribute('accept')).toBe('.pkpass,application/vnd.apple.pkpass');
  }
});
