import { expect, test, type Page } from '@playwright/test';
import { addPass, CAR, failOnErrorsOrCsp, freshApp, startFamily } from './helpers';

// The app's three pages (Passes, History and Family) and the bar at the bottom that leads to them.

/** The link in the bar for the page that is showing. There is always exactly one. */
const current = (page: Page) => page.locator('#tabbar a[aria-current="page"]');

/** Which of the pages is on screen. */
async function showing(page: Page, view: 'home' | 'pass' | 'history' | 'family'): Promise<void> {
  for (const name of ['home', 'pass', 'history', 'family']) {
    const section = page.locator(`#view-${name}`);
    if (name === view) await expect(section).toBeVisible();
    else await expect(section).toBeHidden();
  }
}

test.beforeEach(async ({ page }) => {
  await freshApp(page);
});

test('Passes, History and Family are pages of their own, reached from the bar at the bottom', async ({ page, context }) => {
  const check = await failOnErrorsOrCsp(context);
  await expect(page.locator('#tabbar a > span:not(.visually-hidden)')).toHaveText(['Passes', 'History', 'Family']);
  await showing(page, 'home');
  await expect(current(page)).toHaveId('nav-passes');

  await page.click('#nav-family');
  await showing(page, 'family');
  await expect(page).toHaveURL(/#\/family$/);
  await expect(page).toHaveTitle('Family · Family Passes');
  await expect(page.locator('#view-family h1')).toHaveText('Family');
  await expect(current(page)).toHaveId('nav-family');
  // A page, not something laid over one: no dialog is open, and nothing to close or go back from.
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await expect(page.locator('#back')).toBeHidden();
  await expect(page.locator('#add-open')).toBeHidden();
  await expect(page.locator('#family-start')).toBeVisible();

  await page.click('#nav-history');
  await showing(page, 'history');
  await expect(page).toHaveURL(/#\/history$/);
  await expect(current(page)).toHaveId('nav-history');
  await expect(page.locator('#back')).toBeHidden();

  // Each has its own address: the browser's Back and Forward move between them, and a reload stays.
  await page.goBack();
  await showing(page, 'family');
  await page.goForward();
  await showing(page, 'history');
  await page.goBack();
  await page.reload();
  await showing(page, 'family');
  await expect(current(page)).toHaveId('nav-family');

  await page.click('#nav-passes');
  await showing(page, 'home');
  await expect(page).toHaveTitle('Family Passes');
  await expect(page.locator('#add-open')).toBeVisible();
  check();
});

test('a pass belongs to Passes, and keeps its Back button', async ({ page, context }) => {
  const check = await failOnErrorsOrCsp(context);
  await addPass(page, { number: CAR, name: 'Car' });
  await showing(page, 'pass');
  await expect(current(page)).toHaveId('nav-passes');
  await expect(page.locator('#back')).toBeVisible();
  // Tapping Passes from a pass goes to the list, as Back does.
  await page.click('#nav-passes');
  await showing(page, 'home');
  await page.locator('.pass-card').click();
  await showing(page, 'pass');
  await page.click('#nav-history');
  await showing(page, 'history');
  check();
});

test('the Family page is where the family is set up and looked after', async ({ page, context }) => {
  const check = await failOnErrorsOrCsp(context);
  await startFamily(page);
  await showing(page, 'family');
  await expect(page.locator('#family-phones .phone-name')).toHaveText(['Mike']);
  await expect(page.locator('#family-sync-text')).toContainText('Up to date');

  // The status line above the passes leads here, and so does Settings.
  await page.click('#nav-passes');
  await page.click('#family-status');
  await showing(page, 'family');
  await page.click('#nav-passes');
  await page.click('#settings-open');
  await page.click('#settings-family');
  await expect(page.locator('#settings-dialog')).toBeHidden();
  await showing(page, 'family');

  // And “Manage family” on the History page.
  await page.click('#nav-history');
  await page.click('#history-family');
  await showing(page, 'family');
  await expect(current(page)).toHaveId('nav-family');

  // Leaving stays on the page, which then offers to start again.
  await page.click('#family-leave');
  await page.click('#confirm-yes');
  await expect(page.locator('#toast')).toContainText('You left the family.');
  await showing(page, 'family');
  await expect(page.locator('#family-start')).toBeVisible();
  check();
});

test('the Family tab is marked when a change is waiting to be sent', async ({ page, context }) => {
  const check = await failOnErrorsOrCsp(context, [/ERR_INTERNET_DISCONNECTED/, /Failed to load resource/]);
  await startFamily(page);
  await page.click('#nav-passes');
  await showing(page, 'home');
  await expect(page.locator('#nav-family')).not.toHaveClass(/attention/);
  await expect(page.locator('#nav-family-note')).toBeHidden();

  await context.setOffline(true);
  await addPass(page, { number: CAR, name: 'Car' });
  await expect(page.locator('#nav-family')).toHaveClass(/attention/);
  await expect(page.locator('#nav-family')).toHaveAccessibleName('Family needs attention');

  await context.setOffline(false);
  await expect(page.locator('#nav-family')).not.toHaveClass(/attention/);
  await expect(page.locator('#nav-family')).toHaveAccessibleName('Family');
  check();
});
