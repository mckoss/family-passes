import { expect, test, type Page } from '@playwright/test';
import { addPass, CAR, closeFamily, failOnErrorsOrCsp, familyPhone, freshApp, OFFLINE_ERRORS, startFamily, synced, syncNow, WALK } from './helpers';

// The History page (src/history.ts, src/historyui.ts): the family's members and what each did.

const members = (page: Page) => page.locator('#member-list > li');
const memberNames = (page: Page) => page.locator('#member-list .member-head .phone-name');
const lines = (page: Page) => page.locator('#activity-log > li');
const filters = (page: Page) => page.locator('#activity-filter .filter-chip');

/** What each line of the history says, without its time. */
const said = (page: Page) => page.locator('#activity-log .activity-main');

async function openHistory(page: Page): Promise<void> {
  if (!(await page.locator('#history-open').isVisible())) await page.click('#back');
  await page.click('#history-open');
  await expect(page.locator('#view-history')).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await freshApp(page);
});

test('on a phone that is in no family, the page lists what was done on its passes', async ({ page, context }) => {
  const check = await failOnErrorsOrCsp(context);
  await addPass(page, { number: CAR, name: 'Car' });
  await page.click('#use');
  await page.click('#use');
  await page.click('#undo');
  await openHistory(page);

  await expect(page).toHaveTitle('History · Family Passes');
  await expect(page).toHaveURL(/#\/history$/);
  await expect(page.locator('#view-home')).toBeHidden();
  await expect(page.locator('#add-open')).toBeHidden();
  await expect(page.locator('#view-history h1')).toHaveText('History');

  // The one person there is, with what they used. No phones: there is no family.
  await expect(memberNames(page)).toHaveText(['Mike']);
  await expect(members(page).first().locator('.chip')).toHaveText(['You']);
  await expect(members(page).first().locator('.phone-meta')).toHaveText(['1 ride used']); // the undone one doesn't count
  await expect(page.locator('#members-note')).toHaveText('This phone isn’t in a family. Link your family’s phones, and everyone is listed here with their phones.');
  await expect(page.locator('#history-invite')).toBeHidden();
  await expect(page.locator('#members-error')).toBeHidden();

  // Newest first, each with its pass. One person: nothing to choose between.
  await expect(said(page)).toHaveText(['Mike used 1 ride · undoneCar', 'Mike used 1 rideCar', 'Mike added the passCar']);
  await expect(lines(page).first()).toHaveClass('undone');
  await expect(page.locator('#activity-filter')).toBeHidden();
  await expect(page.locator('#activity-more')).toBeHidden();
  await expect(page.locator('#activity-note')).toBeVisible();

  // A line leads to its pass, and Back from the page to the list of passes.
  await lines(page).nth(1).locator('a').click();
  await expect(page.locator('#view-pass')).toBeVisible();
  await expect(page.locator('#pass-name')).toHaveText('Car');
  await page.goBack();
  await expect(page.locator('#view-history')).toBeVisible();
  await page.click('#back');
  await expect(page.locator('#view-home')).toBeVisible();
  await expect(page.locator('#view-history')).toBeHidden();

  // From here a family can be set up.
  await openHistory(page);
  await expect(page.locator('#history-family')).toHaveText('Set up family sharing');
  await page.click('#history-family');
  await expect(page.locator('#family-dialog')).toBeVisible();
  await expect(page.locator('#family-start')).toBeVisible();
  check();
});

test('with nothing done yet the page says so', async ({ page, context }) => {
  const check = await failOnErrorsOrCsp(context);
  await openHistory(page);
  await expect(memberNames(page)).toHaveText(['Mike']);
  await expect(members(page).first().locator('.phone-meta')).toHaveText(['No rides recorded yet']);
  await expect(page.locator('#activity-card')).toBeHidden();
  await expect(page.locator('#activity-empty')).toHaveText('Nothing yet. Rides and new passes are listed here, with who it was and when.');
  await expect(page.locator('#activity-note')).toBeHidden();
  check();
});

test('in a family the page lists everyone with their phones, and each person’s part', async ({ page: mike, context, browser }, testInfo) => {
  const check = await failOnErrorsOrCsp(context);
  await startFamily(mike);
  await closeFamily(mike);
  await addPass(mike, { number: CAR, name: 'Car' });
  await mike.click('#use');
  await synced(mike);
  const debbie = await familyPhone(mike, browser, testInfo, 'Debbie');
  await addPass(debbie, { number: WALK, kind: 'passenger', name: 'Walk-on' });
  await debbie.locator('.pass-switch a', { hasText: 'Car' }).click();
  await debbie.click('#use');
  await synced(debbie);

  // Mike has the page open; what Debbie did arrives with his next sync.
  await openHistory(mike);
  await expect(mike.locator('#history-family')).toHaveText('Manage family');
  await mike.click('#history-family');
  await syncNow(mike);
  await closeFamily(mike);
  await expect(mike.locator('#view-history')).toBeVisible();

  await expect(memberNames(mike)).toHaveText(['Mike', 'Debbie']);
  const [me, her] = [members(mike).nth(0), members(mike).nth(1)];
  await expect(me.locator('.member-head .chip')).toHaveText(['You']);
  await expect(me.locator('> .phone-meta')).toHaveText(['1 ride used']);
  await expect(me.locator('.member-phones li')).toHaveCount(1);
  await expect(me.locator('.member-phones .phone-meta').first()).toContainText('Set up family sharing');
  await expect(me.locator('.member-phones .chip')).toHaveText(['This phone']);
  await expect(me.getByRole('button', { name: 'Remove' })).toHaveCount(0);
  await expect(her.locator('> .phone-meta')).toHaveText(['1 ride used']);
  await expect(her.locator('.member-phones .phone-meta').first()).toContainText('Joined with an invitation');
  await expect(her.locator('.member-phones .phone-meta').nth(1)).toContainText('Last seen');
  await expect(mike.locator('#members-note')).toBeHidden();

  // Everyone's history, then one person's. (How two people's lines fall between each other
  // depends on the moment, so everyone's is compared as a set; each person's own is in order.)
  const mine = ['Mike used 1 rideCar', 'Mike added the passCar', 'Mike set up family sharing'];
  const hers = ['Debbie used 1 rideCar', 'Debbie added the passWalk-on', 'Debbie joined with an invitation'];
  await expect(filters(mike)).toHaveText(['Everyone', 'Mike', 'Debbie']);
  await expect(filters(mike).nth(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(said(mike)).toHaveCount(6);
  expect((await said(mike).allTextContents()).sort()).toEqual([...mine, ...hers].sort());
  await expect(said(mike).first()).toHaveText(hers[0]);
  await filters(mike).nth(2).click();
  await expect(filters(mike).nth(2)).toHaveAttribute('aria-pressed', 'true');
  await expect(filters(mike).nth(0)).toHaveAttribute('aria-pressed', 'false');
  await expect(said(mike)).toHaveText(hers);
  await filters(mike).nth(1).click();
  await expect(said(mike)).toHaveText(mine);

  // Debbie sees the same, with herself first.
  await openHistory(debbie);
  await expect(memberNames(debbie)).toHaveText(['Debbie', 'Mike']);
  await expect(members(debbie).nth(0).locator('.member-phones .chip')).toHaveText(['This phone']);
  await expect(members(debbie).nth(1).getByRole('button', { name: 'Remove' })).toBeVisible();
  await expect(said(debbie)).toHaveCount(6);

  // The family is managed from here too: invite someone…
  await mike.click('#history-invite');
  await expect(mike.locator('#invite-dialog')).toBeVisible();
  await mike.click('#invite-dialog button:has-text("Done")');
  await expect(mike.locator('#view-history')).toBeVisible();

  // …and remove a phone. Its person stays in the history, without a phone.
  await her.getByRole('button', { name: 'Remove' }).click();
  await expect(mike.locator('#confirm-dialog h1')).toHaveText('Remove Debbie’s phone from the family?');
  await mike.click('#confirm-yes');
  await expect(mike.locator('#toast')).toContainText('Removed Debbie’s phone.');
  await expect(memberNames(mike)).toHaveText(['Mike', 'Debbie']);
  await expect(her.locator('.member-phones li')).toHaveCount(0);
  await expect(her.locator('> .phone-meta')).toHaveText(['1 ride used', 'No phone in the family']);
  await filters(mike).nth(2).click();
  await expect(said(mike)).toHaveText(['Debbie used 1 rideCar', 'Debbie added the passWalk-on']);
  check();
});

test('without a connection the family’s people are still listed, and the phones can be tried again', async ({ page: mike, context, browser }, testInfo) => {
  const check = await failOnErrorsOrCsp(context, OFFLINE_ERRORS);
  await startFamily(mike);
  await closeFamily(mike);
  await familyPhone(mike, browser, testInfo, 'Debbie');
  await synced(mike);

  // Opened afresh, so the list of phones isn't one it already had.
  await mike.reload();
  await expect(mike.locator('#family-status')).toBeVisible();
  await context.setOffline(true);
  await openHistory(mike);
  await expect(mike.locator('#members-error')).toContainText('Couldn’t reach the server.');
  await expect(memberNames(mike)).toHaveText(['Mike', 'Debbie']); // known from what the phones said earlier
  await expect(mike.locator('.member-phones li')).toHaveCount(0);
  await expect(mike.locator('#member-list')).not.toContainText('No phone in the family'); // not known, rather than none
  await mike.click('#members-retry');
  await expect(mike.locator('#members-error')).toContainText('Couldn’t reach the server.');

  // Back online the app syncs by itself, and the page follows: the phones are fetched again.
  await context.setOffline(false);
  await expect(mike.locator('#members-error')).toBeHidden();
  await expect(mike.locator('.member-phones li')).toHaveCount(2);
  check();
});

test('a long history is shown a part at a time', async ({ page, context }) => {
  const check = await failOnErrorsOrCsp(context);
  const t0 = Date.UTC(2026, 10, 1, 17);
  await page.evaluate(
    ([number, at]) => {
      const events = Array.from({ length: 120 }, (_, i) => ({ at: (at as number) + (i + 1) * 3_600_000, by: i % 2 ? 'Debbie' : 'Mike', type: i % 12 === 11 ? 'set' : 'use', n: i % 12 === 11 ? 10 : 1 }));
      const pass = { id: 'car', kind: 'vehicle', name: 'Car', number, total: 10, expires: null, order: '', events, createdAt: at, editedAt: at, addedBy: 'Mike' };
      localStorage.setItem('wsf.passes.v1', JSON.stringify([pass]));
    },
    [CAR, t0] as const,
  );
  await page.reload();
  await openHistory(page);
  await expect(lines(page)).toHaveCount(50);
  await expect(said(page).first()).toHaveText('Debbie set the count to 10 (was 0)Car');
  await page.click('#activity-more');
  await expect(lines(page)).toHaveCount(100);
  await page.click('#activity-more');
  await expect(lines(page)).toHaveCount(121);
  await expect(page.locator('#activity-more')).toBeHidden();
  await expect(said(page).last()).toHaveText('Mike added the passCar');

  // One person's part starts from the top again.
  await filters(page).nth(2).click();
  await expect(lines(page)).toHaveCount(50);
  await page.click('#activity-more');
  await expect(lines(page)).toHaveCount(60);
  check();
});
