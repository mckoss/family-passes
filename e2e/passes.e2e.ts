import { expect, test } from '@playwright/test';
import { addPass, CAR, dayFromNow, failOnPageErrors, freshApp, remaining, scanShownCode, storedPasses, WALK } from './helpers';

test.beforeEach(async ({ page }) => {
  await freshApp(page);
});

test('the Undo for a ride sits beside the Use button on one row, and belongs to its pass', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await addPass(page, { number: WALK, kind: 'passenger', name: 'Walk-ons' });
  await addPass(page, { number: CAR, name: 'Car' });
  await page.locator('#toast-close').click();
  const undo = page.locator('#use-undo');
  await expect(undo).toBeHidden();
  const full = (await page.locator('#use').boundingBox())!;

  await page.click('#use');
  await expect(remaining(page)).toHaveText('19 rides');
  await expect(page.locator('#toast')).toBeHidden(); // no pop-up for a ride
  await expect(undo).toBeVisible();
  const use = (await page.locator('#use').boundingBox())!;
  const box = (await undo.boundingBox())!;
  expect(box.x, 'Undo should be to the right of Use').toBeGreaterThanOrEqual(use.x + use.width);
  expect(box.y, 'on the same row').toBe(use.y);
  expect(use.width, 'Use gives up the room').toBeLessThan(full.width);
  expect(use.height, 'and stays one line tall').toBe(full.height);

  // Another pass's page doesn't offer it.
  await page.click('#nav-passes');
  await page.locator('#pass-list a', { hasText: 'Walk-ons' }).click();
  await expect(page.locator('#pass-name')).toHaveText('Walk-ons');
  await expect(undo).toBeHidden();
  await expect(remaining(page)).toHaveText('10 rides');

  // Nor does coming back to the first: it was about that visit.
  await page.click('#nav-passes');
  await page.locator('#pass-list a', { hasText: 'Car' }).click();
  await expect(remaining(page)).toHaveText('19 rides');
  await expect(undo).toBeHidden();
});

test('on the narrowest phone, Use and Undo fit on one row', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await addPass(page, { number: WALK, kind: 'passenger', name: 'Walk-ons' });
  await page.click('#use');
  const row = (await page.locator('#use-row').boundingBox())!;
  const use = (await page.locator('#use').boundingBox())!;
  const undo = (await page.locator('#use-undo').boundingBox())!;
  expect(undo.x + undo.width, 'Undo should fit inside the row').toBeLessThanOrEqual(row.x + row.width + 0.5);
  expect(undo.y).toBe(use.y);
  expect(await page.locator('#use').evaluate((b) => b.scrollWidth <= b.clientWidth)).toBe(true);
});

test('Undo beside the Use button takes back that ride, then goes away', async ({ page }) => {
  await addPass(page, { number: CAR, name: 'Car' });
  await page.click('#use');
  await expect(remaining(page)).toHaveText('19 rides');
  await page.click('#use-undo');
  await expect(remaining(page)).toHaveText('20 rides');
  await expect(page.locator('#use-undo')).toBeHidden();
  await expect(page.locator('#log li.undone')).toHaveCount(1);
});

test('a new vehicle pass shows a code that scans as its number, with 20 rides', async ({ page }) => {
  const check = failOnPageErrors(page);
  await expect(page.locator('#empty')).toBeVisible();
  // Pasted numbers often carry spaces.
  await addPass(page, { number: '1234 5678 9012 3456 7890 12', name: 'Car' });

  expect(await scanShownCode(page)).toBe(CAR);
  await expect(page.locator('#number')).toHaveText('1234 5678 9012 3456 7890 12');
  await expect(page.locator('#pass-name')).toHaveText('Car');
  await expect(remaining(page)).toHaveText('20 rides');
  await expect(page.locator('#stepper')).toBeHidden();
  await expect(page.locator('#use')).toHaveText('Use 1 ride');
  check();
});

test('using a ride counts down, can be undone, and survives a reload', async ({ page }) => {
  await addPass(page, { number: CAR });
  await page.click('#use');
  await expect(remaining(page)).toHaveText('19 rides');
  await expect(page.locator('#log li')).toHaveCount(1);

  await expect(page.locator('#log li')).toContainText('Mike used 1 ride');

  await page.click('#use-undo');
  await expect(remaining(page)).toHaveText('20 rides');
  // An undone ride stays in the history, marked, so other phones learn of the undo too.
  await expect(page.locator('#log li')).toHaveCount(1);
  await expect(page.locator('#log li.undone')).toContainText('Mike used 1 ride · undone');
  await expect(page.locator('#undo')).toBeDisabled();

  await page.click('#use');
  await page.click('#use');
  await page.reload();
  await expect(remaining(page)).toHaveText('18 rides');
  await expect(page.locator('#log li')).toHaveCount(3);
  expect(await scanShownCode(page)).toBe(CAR);

  await page.click('#undo');
  await expect(remaining(page)).toHaveText('19 rides');
  await expect(page.locator('#log li.undone')).toHaveCount(2);
});

test('a passenger pass starts with 10 rides, and Use takes one at a time', async ({ page }) => {
  await addPass(page, { number: WALK, kind: 'passenger', name: 'Walk-ons' });
  await expect(remaining(page)).toHaveText('10 rides');
  // No rider count to set by mistake: a family walking on taps Use once each.
  await expect(page.locator('#count-up, #count-down, #stepper')).toHaveCount(0);
  await expect(page.locator('#use')).toHaveText('Use 1 ride');
  for (let i = 0; i < 3; i++) await page.click('#use');
  await expect(remaining(page)).toHaveText('7 rides');
  await expect(page.locator('#log li')).toHaveCount(3);
  await expect(page.locator('#log li').first()).toContainText('Mike used 1 ride');
});

test('a used-up pass can be archived, is listed apart, can be checked, and can be moved back', async ({ page }) => {
  await addPass(page, { number: WALK, kind: 'passenger', name: 'Walk-ons', remaining: 2 });
  await addPass(page, { number: CAR, name: 'Car' });
  await page.click('#nav-passes');
  await page.locator('#pass-list a', { hasText: 'Walk-ons' }).click();
  await expect(page.locator('#archive-row')).toBeHidden(); // only once it is used up
  await page.click('#use');
  await page.click('#use');
  await expect(remaining(page)).toHaveText('0 rides');
  await expect(page.locator('#use')).toBeDisabled();
  await expect(page.locator('#notice')).toContainText('No rides left');
  await expect(page.locator('#archive')).toHaveText('Archive pass');

  await page.click('#archive');
  await expect(page.locator('#view-home')).toBeVisible();
  await expect(page.locator('#toast')).toContainText('Archived “Walk-ons”.');
  await expect(page.locator('#pass-list .pass-card-name')).toHaveText(['Car']);
  await expect(page.locator('#archived summary')).toHaveText('Archived passes (1)');
  await expect(page.locator('#archived-list')).toBeHidden(); // folded away until opened
  // Not offered when switching between the passes in use.
  await page.locator('#pass-list a', { hasText: 'Car' }).click();
  await expect(page.locator('#pass-switch')).toBeHidden();

  await page.click('#nav-passes');
  await page.click('#archived summary');
  await page.locator('#archived-list a', { hasText: 'Walk-ons' }).click();
  await expect(page.locator('#notice')).toContainText('Archived. If you think its count is wrong, check it on WSF');
  await expect(page.locator('#use-row')).toBeHidden();
  await expect(page.locator('#check')).toBeVisible();
  await expect(page.locator('#fix-count')).toBeVisible();
  expect(await scanShownCode(page)).toBe(WALK);
  expect((await storedPasses(page)).find((p) => p.number === WALK)).toMatchObject({ archived: true });

  // WSF says it still has rides: correct the count, and move it back.
  await page.click('#fix-count');
  await page.fill('#count-input', '4');
  await page.click('#count-dialog button[value="save"]');
  await expect(remaining(page)).toHaveText('4 rides');
  await expect(page.locator('#archive')).toHaveText('Move back to passes');
  await page.click('#archive');
  await expect(page.locator('#toast')).toContainText('Moved “Walk-ons” back to your passes.');
  await expect(page.locator('#use-row')).toBeVisible();
  await expect(page.locator('#archive-row')).toBeHidden();
  await page.click('#nav-passes');
  await expect(page.locator('#pass-list .pass-card-name')).toHaveText(['Car', 'Walk-ons']);
  await expect(page.locator('#archived')).toBeHidden();
  await page.reload();
  await expect(page.locator('#pass-list .pass-card-name')).toHaveText(['Car', 'Walk-ons']);
});

test('the type sets the default rides until they are changed by hand', async ({ page }) => {
  await page.click('#add-open');
  await expect(page.locator('#f-total')).toHaveValue('20');
  await page.check('input[name="kind"][value="passenger"]');
  await expect(page.locator('#f-total')).toHaveValue('10');
  await expect(page.locator('#f-remaining')).toHaveValue('10');
  await page.fill('#f-total', '6');
  await expect(page.locator('#f-remaining')).toHaveValue('6');
  await page.check('input[name="kind"][value="vehicle"]');
  await expect(page.locator('#f-total')).toHaveValue('6');
});

test('with a vehicle pass saved, the next pass defaults to passenger', async ({ page }) => {
  await addPass(page, { number: CAR });
  await page.click('#back');
  await page.click('#add-open');
  await expect(page.locator('input[name="kind"][value="passenger"]')).toBeChecked();
  await expect(page.locator('#f-total')).toHaveValue('10');
});

test('a pass that isn’t a ferry pass, such as a membership with a short number, is kept and its code scans', async ({ page }) => {
  const check = failOnPageErrors(page);
  // The landing page says other passes with a QR code can be kept: a short number, and one with letters.
  await addPass(page, { number: '000 111 222', kind: 'passenger', name: 'Museum' });
  expect(await scanShownCode(page)).toBe('000111222');
  await addPass(page, { number: 'MEMBER-00042-A', kind: 'passenger', name: 'Pool' });
  expect(await scanShownCode(page)).toBe('MEMBER-00042-A');
  await page.reload();
  expect(await scanShownCode(page)).toBe('MEMBER-00042-A');
  check();
});

test('two passes are listed, and can be switched between while presenting', async ({ page }) => {
  await addPass(page, { number: WALK, kind: 'passenger', name: 'Walk-ons' });
  await addPass(page, { number: CAR, kind: 'vehicle', name: 'Car' });
  await page.click('#back');

  // Vehicle first, whatever order they were added in.
  await expect(page.locator('.pass-card-name')).toHaveText(['Car', 'Walk-ons']);
  await expect(page.locator('.pass-card-count strong')).toHaveText(['20', '10']);

  await page.locator('.pass-card', { hasText: 'Car' }).click();
  expect(await scanShownCode(page)).toBe(CAR);
  await page.click('#use');

  await page.locator('#pass-switch a', { hasText: 'Walk-ons' }).click();
  await expect(page.locator('#pass-name')).toHaveText('Walk-ons');
  expect(await scanShownCode(page)).toBe(WALK);
  await expect(remaining(page)).toHaveText('10 rides');
  await expect(page.locator('#pass-switch a', { hasText: 'Car' }).locator('.switch-count')).toHaveText('19');

  // The phone's back button returns to the previous pass, then to the list.
  await page.goBack();
  await expect(page.locator('#pass-name')).toHaveText('Car');
});

test('the same pass can’t be saved twice', async ({ page }) => {
  await addPass(page, { number: CAR, name: 'Car' });
  await page.click('#back');
  await page.click('#add-open');
  await page.fill('#f-number', CAR);
  await page.click('#pass-save');
  await expect(page.locator('#pass-dialog')).toBeVisible();
  expect(await page.locator('#f-number').evaluate((el: HTMLInputElement) => el.validationMessage)).toContain('already saved as “Car”');
  expect(await storedPasses(page)).toHaveLength(1);
});

test('a pass needs a number', async ({ page }) => {
  await page.click('#add-open');
  await page.click('#pass-save');
  await expect(page.locator('#pass-dialog')).toBeVisible();
  expect(await storedPasses(page)).toHaveLength(0);
});

test('the count can be corrected to match WSF, and the correction undone', async ({ page }) => {
  await addPass(page, { number: CAR });
  await page.click('#fix-count');
  await expect(page.locator('#count-input')).toHaveValue('20');
  await page.fill('#count-input', '13');
  await page.keyboard.press('Enter');
  await expect(remaining(page)).toHaveText('13 rides');
  await expect(page.locator('#log li').first()).toContainText('Mike set the count to 13 (was 20)');

  await page.click('#fix-count');
  await page.fill('#count-input', '2');
  await page.click('#count-cancel');
  await expect(remaining(page)).toHaveText('13 rides');

  await page.click('#undo');
  await expect(remaining(page)).toHaveText('20 rides');
});

test('a pass can be edited', async ({ page }) => {
  await addPass(page, { number: CAR, name: 'Car' });
  await page.click('#edit');
  await expect(page.locator('#pass-dialog-title')).toHaveText('Edit pass');
  await expect(page.locator('#import')).toBeHidden();
  await page.fill('#f-name', 'Truck');
  await page.fill('#f-remaining', '5');
  await page.click('#pass-save');
  await expect(page.locator('#pass-name')).toHaveText('Truck');
  await expect(remaining(page)).toHaveText('5 rides');
  await expect(page.locator('#log li')).toHaveCount(1);
  expect(await scanShownCode(page)).toBe(CAR);
});

// The header stays on screen while the page scrolls. With larger text the buttons sit below the
// fold, so the page is scrolled when the code comes back into view.
test('a code scrolled back into view is not hidden under the header', async ({ page }) => {
  await addPass(page, { number: CAR, name: 'Car' });
  await page.addStyleTag({ content: 'body { line-height: 2.2 !important }' });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(100);

  await page.locator('#qr').scrollIntoViewIfNeeded();
  const header = await page.locator('header').boundingBox();
  const qr = await page.locator('#qr').boundingBox();
  expect(qr!.y).toBeGreaterThanOrEqual(header!.y + header!.height);
  expect(await scanShownCode(page)).toBe(CAR);
});

test('closing a changed form asks before discarding', async ({ page }) => {
  await page.click('#add-open');
  await page.click('#pass-cancel'); // nothing typed: closes straight away
  await expect(page.locator('#pass-dialog')).toBeHidden();

  await page.click('#add-open');
  await page.fill('#f-number', CAR);
  await page.click('#pass-cancel');
  await expect(page.locator('#pass-dialog')).toBeVisible();
  await expect(page.locator('#discard-note')).toBeVisible();
  // Cancel again doesn't discard; only Discard does.
  await page.click('#pass-cancel');
  await expect(page.locator('#pass-dialog')).toBeVisible();
  await page.click('#pass-discard');
  await expect(page.locator('#pass-dialog')).toBeHidden();
  expect(await storedPasses(page)).toHaveLength(0);
});

test('deleting a pass asks first', async ({ page }) => {
  await addPass(page, { number: CAR, name: 'Car' });
  await page.click('#edit');
  await page.click('#pass-delete');
  await expect(page.locator('#delete-dialog')).toContainText('“Car”');
  await page.click('#delete-dialog button[value="cancel"]');
  await expect(page.locator('#pass-dialog')).toBeVisible();
  expect(await storedPasses(page)).toHaveLength(1);

  await page.click('#pass-delete');
  await page.click('#delete-dialog button[value="delete"]');
  await expect(page.locator('#view-home')).toBeVisible();
  await expect(page.locator('#empty')).toBeVisible();
  expect(await storedPasses(page)).toHaveLength(0);
});

test('expiring and expired passes are flagged', async ({ page }) => {
  await addPass(page, { number: CAR, name: 'Car', expires: await dayFromNow(page, 5) });
  await expect(page.locator('#notice')).toContainText('Expires in 5 days');
  await addPass(page, { number: WALK, kind: 'passenger', name: 'Old', expires: await dayFromNow(page, -2) });
  await expect(page.locator('#notice')).toContainText('expired');
  await expect(page.locator('#use')).toBeEnabled(); // the date may be wrong; the terminal decides

  await page.click('#back');
  await expect(page.locator('.pass-card', { hasText: 'Car' }).locator('.chip')).toHaveText('Expires in 5 days');
  await expect(page.locator('.pass-card', { hasText: 'Old' }).locator('.chip')).toHaveText('Expired');
});

test('the code is black on white and large, in dark mode too', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await addPass(page, { number: CAR });
  expect(await scanShownCode(page)).toBe(CAR);
  const box = (await page.locator('#qr').boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.width).toBeGreaterThan(viewport.width * 0.8);
  expect(box.y + box.height).toBeLessThan(viewport.height); // whole code on screen without scrolling
  expect(await page.locator('#view-pass .qr-card').evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(255, 255, 255)');
});

test('a partly used pass shows who entered its starting count', async ({ page }) => {
  await addPass(page, { number: CAR, remaining: 14 });
  await expect(remaining(page)).toHaveText('14 rides');
  await expect(page.locator('#log li')).toContainText('Mike set the count to 14 (was 20)');
});
