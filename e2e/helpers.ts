import { expect, type Browser, type BrowserContext, type Locator, type Page, type TestInfo } from '@playwright/test';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import QRCode from 'qrcode';
import { makeZip, wsfPassJson } from '../src/zipfixture';

// Made-up pass numbers, in the 22-digit form WSF uses.
export const CAR = '1234567890123456789012';
export const WALK = '9876543210987654321098';

/**
 * Open the app with no passes, as a phone whose owner has already given their name (pass `null`
 * for a phone that has never been asked).
 */
export async function freshApp(page: Page, user: string | null = 'Mike'): Promise<void> {
  await page.goto('./');
  await page.evaluate((name) => {
    localStorage.clear();
    if (name) localStorage.setItem('wsf.settings.v1', JSON.stringify({ user: name }));
  }, user);
  await page.reload();
  await expect(page.locator('#app-version')).toHaveText(/^v\d+\.\d+\.\d+$/);
}

/** A second phone: its own storage, opened as `user`. */
export async function otherPhone(browser: Browser, testInfo: TestInfo, user: string | null, init?: (context: BrowserContext) => Promise<void>): Promise<Page> {
  const context = await browser.newContext({ ...testInfo.project.use, serviceWorkers: 'block' });
  await init?.(context);
  const page = await context.newPage();
  await freshApp(page, user);
  return page;
}

/** The link in the sync code currently on screen, read as another phone's camera would. */
export async function shownSyncLink(page: Page): Promise<string> {
  const text = decodePng(await page.locator('#sync-qr').screenshot());
  expect(text, 'sync code should scan').toBeTruthy();
  return text!;
}

/**
 * Replace the camera with a canvas stream showing `text` as a QR code on a busy background, so
 * camera scanning can be tested headlessly.
 */
export async function fakeCamera(context: BrowserContext, text: string): Promise<void> {
  const dataUrl = await QRCode.toDataURL(text, { width: 420, margin: 4, errorCorrectionLevel: 'L' });
  await context.addInitScript((src: string) => {
    // A blank page (about:blank, or one a test fills in itself) has no camera to replace.
    if (!navigator.mediaDevices) return;
    navigator.mediaDevices.getUserMedia = async () => {
      const c = document.createElement('canvas');
      c.width = 640;
      c.height = 480;
      const g = c.getContext('2d')!;
      const img = new Image();
      img.src = src;
      await img.decode();
      const draw = () => {
        g.fillStyle = '#887766';
        g.fillRect(0, 0, 640, 480);
        g.drawImage(img, 110, 30, 420, 420);
      };
      draw();
      setInterval(draw, 60);
      return c.captureStream(15);
    };
  }, dataUrl);
}

/** Fail the test on uncaught page errors and console errors. */
export function failOnPageErrors(page: Page): () => void {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  return () => expect(errors, 'page errors').toEqual([]);
}

/**
 * Fail the test on uncaught page errors, console errors and anything the server's
 * Content-Security-Policy blocked, in every page of `context`. Call it before the first page
 * loads; call what it returns at the end of the test. `allow` lists console errors the test brings about on purpose (the browser
 * logs one for every request that fails or is refused).
 */
export async function failOnErrorsOrCsp(context: BrowserContext, allow: RegExp[] = []): Promise<() => void> {
  const errors: string[] = [];
  const violations: string[] = [];
  context.on('weberror', (e) => errors.push(e.error().message));
  context.on('console', (m) => {
    if (m.type() === 'error' && !allow.some((ok) => ok.test(m.text()))) errors.push(m.text());
  });
  // Kept on the test's side, so that a reload doesn't lose what the page before it reported.
  await context.exposeFunction('__cspViolation', (text: string) => violations.push(text));
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      const report = (window as unknown as { __cspViolation(text: string): void }).__cspViolation;
      report(`${e.violatedDirective} blocked ${e.blockedURI || 'inline code'} (${e.sourceFile ?? ''}:${e.lineNumber})`);
    });
  });
  return () => {
    expect(violations, 'Content-Security-Policy violations').toEqual([]);
    expect(errors, 'page errors').toEqual([]);
  };
}

/** Console errors the browser logs when a request fails because the phone is offline. */
export const OFFLINE_ERRORS = [/ERR_INTERNET_DISCONNECTED/, /Failed to load resource/];
/** The console error for a request the server refused, by HTTP status. */
export const refused = (status: number): RegExp => new RegExp(`the server responded with a status of ${status}`);

export interface NewPass {
  /** Empty for a pass without one, which only a pass of kind 'other' can be. */
  number: string;
  kind?: 'vehicle' | 'passenger' | 'other';
  name?: string;
  notes?: string;
  total?: number;
  remaining?: number;
  expires?: string;
}

/** Add a pass through the form. Ends on the new pass's own view. */
export async function addPass(page: Page, p: NewPass): Promise<void> {
  if (!(await page.locator('#add-open').isVisible())) await page.click('#back');
  await page.click('#add-open');
  await page.fill('#f-number', p.number);
  if (p.kind) await page.check(`input[name="kind"][value="${p.kind}"]`);
  if (p.name !== undefined) await page.fill('#f-name', p.name);
  if (p.total !== undefined) await page.fill('#f-total', String(p.total));
  if (p.remaining !== undefined) await page.fill('#f-remaining', String(p.remaining));
  if (p.expires !== undefined) await page.fill('#f-expires', p.expires);
  if (p.notes !== undefined) await page.fill('#f-notes', p.notes);
  await page.click('#pass-save');
  await expect(page.locator('#pass-dialog')).toBeHidden();
  await expect(page.locator('#view-pass')).toBeVisible();
}

/** Read a QR code out of a PNG, as the terminal's scanner would. */
export function decodePng(png: Buffer): string | null {
  const { width, height, data } = PNG.sync.read(png);
  return jsQR(new Uint8ClampedArray(data), width, height)?.data ?? null;
}

/** What a scanner reads from the code currently on screen. */
export async function scanShownCode(page: Page): Promise<string | null> {
  return decodePng(await page.locator('#qr').screenshot());
}

/** A YYYY-MM-DD date `days` from today, in the browser's time zone. */
export function dayFromNow(page: Page, days: number): Promise<string> {
  return page.evaluate((n) => {
    const d = new Date();
    d.setDate(d.getDate() + n);
    const p = (x: number) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }, days);
}

export interface FakePass {
  number: string;
  title: string;
  expires: string;
  order?: string;
  /** Leave the QR code out, as in a cropped screenshot. */
  noQr?: boolean;
}

/**
 * A picture laid out like a wallet app's view of a WSF pass: issuer, product name, QR code, the
 * number under it, and the expiration date. Rendered here, so no real pass is stored in the repo.
 */
export async function passScreenshot(page: Page, testInfo: TestInfo, name: string, pass: FakePass): Promise<string> {
  const qr = pass.noQr ? '' : await QRCode.toDataURL(pass.number, { width: 330, margin: 2 });
  const shot = await page.context().newPage();
  await shot.setViewportSize({ width: 540, height: 1100 });
  await shot.setContent(`<!doctype html><body style="margin:0;padding:60px 24px;font-family:Arial,sans-serif;background:#f3f3f3;color:#111;text-align:center">
    <p style="font-size:20px;margin:60px 0 12px">Washington State Ferries</p>
    <h1 style="font-size:44px;line-height:1.15;margin:0 0 16px">${pass.title}</h1>
    <p style="font-size:20px;margin:0 0 24px">Description</p>
    ${qr ? `<img src="${qr}" width="330" height="330" style="border-radius:12px">` : '<div style="height:120px"></div>'}
    <p style="font-size:19px;font-weight:bold;margin:14px 0 40px">${pass.number}</p>
    <div style="display:flex;justify-content:space-between;text-align:left;font-size:18px">
      <div>PLU<br><b>502895271AWOPK</b></div>
      <div style="text-align:right">Expiration Date<br><b>${pass.expires}</b></div>
    </div>
    <div style="text-align:left;font-size:18px;margin-top:24px">Order Number<br><b>${pass.order ?? '20261023-12345678'}</b></div>
  </body>`);
  const path = testInfo.outputPath(name);
  await shot.screenshot({ path });
  await shot.close();
  return path;
}

/** Passes currently stored, as the app reads them. */
export function storedPasses(page: Page): Promise<Record<string, unknown>[]> {
  return page.evaluate(() => JSON.parse(localStorage.getItem('wsf.passes.v1') ?? '[]'));
}

export const remaining = (page: Page): Locator => page.locator('#remaining');

/** A made-up Apple Wallet pass file shaped like the one WSF offers for download. */
export async function walletFile(
  pass: { number: string; title: string; expires: string; order?: string },
  name = 'AppleWallet_test.pkpass',
): Promise<{ name: string; mimeType: string; buffer: Buffer }> {
  const buffer = Buffer.from(await makeZip({ 'icon.png': new Uint8Array(64), 'pass.json': wsfPassJson(pass) }));
  return { name, mimeType: 'application/vnd.apple.pkpass', buffer };
}


// ---------- family ----------

/** Open the Family dialog, from wherever the app is. */
export async function openFamily(page: Page): Promise<void> {
  const dialog = page.locator('#family-dialog');
  if (await dialog.isVisible()) return;
  // Going by the address rather than by what is on screen: the view changes a moment after it.
  if (/^#\/(pass\/|history$)/.test(new URL(page.url()).hash)) await page.click('#back');
  // The status line when the phone is in a family, the button when it isn't.
  await page.locator('#family-status:visible, #family-open:visible').click();
  await expect(dialog).toBeVisible();
}

export async function closeFamily(page: Page): Promise<void> {
  await page.click('#family-dialog button:has-text("Done")');
  await expect(page.locator('#family-dialog')).toBeHidden();
}

/** Set up family sharing on a phone that isn't in a family, and put away the first invitation it shows. Leaves the Family dialog open. */
export async function startFamily(page: Page): Promise<void> {
  await openFamily(page);
  await page.click('#family-start');
  await expect(page.locator('#toast')).toContainText('Family sharing is on');
  // The first invitation is shown straight away.
  await expect(page.locator('#invite-dialog')).toBeVisible();
  await page.click('#invite-dialog button:has-text("Done")');
  await expect(page.locator('#invite-dialog')).toBeHidden();
  await expect(page.locator('#family-active')).toBeVisible();
}

/**
 * Tap “Sync now” and wait for the sync to finish. It sends everything this phone has changed and
 * fetches everything the server has, so after it on one phone and then the other, the second has
 * what the first did. Leaves the Family dialog open.
 */
export async function syncNow(page: Page): Promise<void> {
  await openFamily(page);
  const button = page.locator('#family-sync-now');
  await button.click();
  await expect(button).not.toHaveAttribute('aria-disabled', 'true');
  await expect(page.locator('#family-sync-text')).toContainText('Up to date');
}

/** Sync, then go back to the list of passes. */
export async function synced(page: Page): Promise<void> {
  await syncNow(page);
  await closeFamily(page);
}

/** Make an invitation and read its link off the QR code, as the other phone's camera would. */
export async function inviteLink(page: Page): Promise<string> {
  await openFamily(page);
  await page.click('#family-invite');
  await expect(page.locator('#invite-dialog')).toBeVisible();
  const link = decodePng(await page.locator('#invite-qr').screenshot());
  expect(link, 'invitation code should scan').toMatch(/\/app\/#join=[\w-]{43}\.[\w-]{22}$/);
  await page.click('#invite-dialog button:has-text("Done")');
  await closeFamily(page);
  return link!;
}

/** Open a family link, agree to join, and close the Family dialog that follows. */
export async function joinWith(page: Page, link: string, toast = 'You’ve joined the family.'): Promise<void> {
  await page.goto(link);
  await expect(page.locator('#join-confirm')).toBeVisible();
  await page.click('#join-yes');
  await expect(page.locator('#toast')).toContainText(toast);
  await expect(page.locator('#family-active')).toBeVisible();
  await closeFamily(page);
}

/** A second phone, opened as `user` and joined to `first`'s family. `init` is as for `otherPhone`. */
export async function familyPhone(
  first: Page,
  browser: Browser,
  testInfo: TestInfo,
  user: string,
  init?: (context: BrowserContext) => Promise<void>,
): Promise<Page> {
  const link = await inviteLink(first);
  const page = await otherPhone(browser, testInfo, user, init);
  await joinWith(page, link);
  return page;
}
