import { writeFileSync } from 'node:fs';
import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from '@playwright/test';
import {
  addPass,
  CAR,
  closeFamily,
  decodePng,
  failOnErrorsOrCsp,
  fakeCamera,
  familyPhone,
  freshApp,
  inviteLink,
  joinWith,
  OFFLINE_ERRORS,
  openFamily,
  otherPhone,
  passScreenshot,
  refused,
  remaining,
  scanShownCode,
  shownSyncLink,
  startFamily,
  storedPasses,
  synced,
  syncNow,
  WALK,
  walletFile,
} from './helpers';

// These run against the real server (see playwright.config.ts). Each phone is a browser context of
// its own; each test starts its own family, so they don't see one another's.
// (Plain ASCII titles: one names the output folder, and Chromium can't read files from some non-ASCII paths.)

/** A third made-up pass number. */
const TRUCK = '5555666677778888999900';

interface Phone {
  page: Page;
  /** Fails the test if the phone logged an error or broke the Content-Security-Policy. */
  check: () => void;
}

/** What `otherPhone` and `familyPhone` take to set a context up: here, to watch it for errors. */
function watching(allow: RegExp[], also?: (context: BrowserContext) => Promise<void>): { init: (context: BrowserContext) => Promise<void>; check: () => void } {
  let check = () => {};
  return {
    init: async (context) => {
      await also?.(context);
      check = await failOnErrorsOrCsp(context, allow);
    },
    check: () => check(),
  };
}

test('archiving a pass, and moving it back, reaches the other phone', async ({ page: mike, context, browser }, testInfo) => {
  const checkMike = await failOnErrorsOrCsp(context);
  await mikesFamily(mike);
  const { page: debbie, check: checkDebbie } = await joined(mike, browser, testInfo, 'Debbie');

  await mike.locator('.pass-card').click();
  await mike.click('#fix-count');
  await mike.fill('#count-input', '0');
  await mike.click('#count-dialog button[value="save"]');
  await mike.click('#archive');
  await expect(mike.locator('#archived-list .pass-card-name')).toHaveText(['Car']);
  await synced(mike);
  await synced(debbie);
  await expect(debbie.locator('#pass-list .pass-card')).toHaveCount(0);
  await expect(debbie.locator('#archived-list .pass-card-name')).toHaveText(['Car']);

  await debbie.click('#archived summary');
  await debbie.locator('#archived-list .pass-card').click();
  await debbie.click('#archive'); // Move back to passes
  await synced(debbie);
  await synced(mike);
  await expect(mike.locator('#pass-list .pass-card-name')).toHaveText(['Car']);
  await expect(mike.locator('#archived')).toBeHidden();

  checkMike();
  checkDebbie();
});

/** A phone that isn't in any family, watched for errors. `allow` lists the console errors the test causes on purpose. */
async function phone(browser: Browser, testInfo: TestInfo, user: string | null, allow: RegExp[] = [], also?: (context: BrowserContext) => Promise<void>): Promise<Phone> {
  const { init, check } = watching(allow, also);
  return { page: await otherPhone(browser, testInfo, user, init), check };
}

/** A phone joined to `first`'s family by invitation, watched for errors. */
async function joined(first: Page, browser: Browser, testInfo: TestInfo, user: string, allow: RegExp[] = []): Promise<Phone> {
  const { init, check } = watching(allow);
  return { page: await familyPhone(first, browser, testInfo, user, init), check };
}

/** Mike's phone with one pass, in a family he has just started. Ends on the list of passes. */
async function mikesFamily(mike: Page): Promise<void> {
  await freshApp(mike);
  await addPass(mike, { number: CAR, name: 'Car' });
  await startFamily(mike);
  await closeFamily(mike);
}

const passNames = (page: Page) => page.locator('.pass-card-name');
const rideCounts = (page: Page) => page.locator('.pass-card-count strong');

test('starting a family asks for a name, and an invited phone joins by link and gets the passes', async ({ page: mike, context, browser }, testInfo) => {
  const checkMike = await failOnErrorsOrCsp(context);
  await freshApp(mike, null);
  // The name question put off, as some browsers allow.
  await mike.locator('#name-dialog').evaluate((d: HTMLDialogElement) => d.close());

  await openFamily(mike);
  await expect(mike.locator('#family-none')).toContainText('What is shared is encrypted on your phones; the server can’t read it.');
  await expect(mike.locator('#family-none a')).toHaveAttribute('href', '/#privacy');
  await mike.click('#family-start');
  await expect(mike.locator('#name-dialog')).toBeVisible();
  await mike.fill('#name-input', 'Mike');
  await mike.keyboard.press('Enter');
  await expect(mike.locator('#toast')).toContainText('Family sharing is on');
  // The first invitation is shown straight away, since inviting is what was asked for.
  await expect(mike.locator('#invite-dialog')).toBeVisible();
  await expect(mike.locator('#invite-title')).toHaveText('Invite a family member');
  // The message can be dismissed without the dialog under it going too.
  await mike.click('#toast-close');
  await expect(mike.locator('#toast')).toBeHidden();
  await expect(mike.locator('#invite-dialog')).toBeVisible();
  await mike.click('#invite-dialog button:has-text("Done")');
  await expect(mike.locator('#family-active')).toBeVisible();
  await expect(mike.locator('#family-invite')).toHaveText('Invite a family member');
  await expect(mike.locator('#family-phones .phone-name')).toHaveText(['Mike']);
  await expect(mike.locator('#family-sync-text')).toHaveText('Up to date · synced just now');
  await closeFamily(mike);
  await expect(mike.locator('#family-status')).toHaveText('Family · up to date');
  await expect(mike.locator('#family-status')).toBeVisible();

  await addPass(mike, { number: CAR, name: 'Car' });
  await synced(mike);
  const link = await inviteLink(mike);

  // Debbie opens the link. The family's key is out of the address bar before she is asked anything.
  const debbie = await phone(browser, testInfo, 'Debbie');
  await debbie.page.goto(link);
  await expect(debbie.page.locator('#join-confirm')).toBeVisible();
  expect(new URL(debbie.page.url()).hash).toBe('');
  await expect(debbie.page.locator('#join-confirm')).toContainText('Join this family?');
  await expect(debbie.page.locator('#join-confirm-text')).toHaveText(
    'This phone’s passes will be shared with the family, and the family’s passes will appear here.',
  );
  await expect(debbie.page.locator('#join-ios')).toBeHidden();

  // Someone else opens the same link and doesn't answer. Opening it uses nothing up.
  const eve = await phone(browser, testInfo, 'Eve', [refused(403)]);
  await eve.page.goto(link);
  await expect(eve.page.locator('#join-confirm')).toBeVisible();

  await debbie.page.click('#join-yes');
  await expect(debbie.page.locator('#toast')).toContainText('You’ve joined the family.');
  await expect(debbie.page.locator('#family-active')).toBeVisible();
  await closeFamily(debbie.page);
  await expect(passNames(debbie.page)).toHaveText(['Car']);
  await debbie.page.locator('.pass-card').click();
  await expect(remaining(debbie.page)).toHaveText('20 rides');
  expect(await scanShownCode(debbie.page)).toBe(CAR);
  await expect(debbie.page.locator('#log-added')).toContainText('Mike added this pass');

  // The invitation worked once: it doesn't work for Eve.
  await eve.page.click('#join-yes');
  await expect(eve.page.locator('#join-status')).toHaveText('That invitation has expired or was already used. Ask for a new one.');
  await expect(eve.page.locator('#join-confirm')).toBeVisible();
  await eve.page.click('#join-no');
  await expect(eve.page.locator('#join-confirm')).toBeHidden();
  await expect(eve.page.locator('#family-status')).toBeHidden();
  expect(await storedPasses(eve.page)).toHaveLength(0);

  checkMike();
  debbie.check();
  eve.check();
});

test('rides, new passes and deletions reach the other phone', async ({ page: mike, context, browser }, testInfo) => {
  const checkMike = await failOnErrorsOrCsp(context);
  await mikesFamily(mike);
  const { page: debbie, check: checkDebbie } = await joined(mike, browser, testInfo, 'Debbie');

  // A ride used on Debbie's phone shows on Mike's, with her name.
  await debbie.locator('.pass-card').click();
  await debbie.click('#use');
  await expect(remaining(debbie)).toHaveText('19 rides');
  await synced(debbie);
  await synced(mike);
  await expect(rideCounts(mike)).toHaveText(['19']);
  await mike.locator('.pass-card').click();
  await expect(mike.locator('#log li')).toContainText('Debbie used 1 ride');
  await expect(mike.locator('#log-added')).toContainText('Mike added this pass');

  // A pass added on Debbie's phone appears on Mike's.
  await addPass(debbie, { number: WALK, kind: 'passenger', name: 'Walk-ons' });
  await synced(debbie);
  await synced(mike);
  await expect(passNames(mike)).toHaveText(['Car', 'Walk-ons']);
  await mike.locator('.pass-card', { hasText: 'Walk-ons' }).click();
  await expect(mike.locator('#log-added')).toContainText('Debbie added this pass');

  // A pass deleted on Mike's phone goes from Debbie's too, and he is told it will.
  await mike.locator('#pass-switch a', { hasText: 'Car' }).click();
  await mike.click('#edit');
  await mike.click('#pass-delete');
  await expect(mike.locator('#delete-family')).toBeVisible();
  await expect(mike.locator('#delete-family')).toHaveText('It will be removed from every phone in the family.');
  await mike.click('#delete-dialog button[value="delete"]');
  await expect(passNames(mike)).toHaveText(['Walk-ons']);
  await synced(mike);
  await synced(debbie);
  await expect(passNames(debbie)).toHaveText(['Walk-ons']);
  expect(await storedPasses(debbie)).toHaveLength(1);

  checkMike();
  checkDebbie();
});

test('a phone that already has passes joins, and both phones end with all of them', async ({ page: mike, context, browser }, testInfo) => {
  const checkMike = await failOnErrorsOrCsp(context);
  await mikesFamily(mike);
  const link = await inviteLink(mike);

  const { page: debbie, check: checkDebbie } = await phone(browser, testInfo, 'Debbie');
  await addPass(debbie, { number: WALK, kind: 'passenger', name: 'Walk-ons', remaining: 7 });
  await joinWith(debbie, link);
  await expect(passNames(debbie)).toHaveText(['Car', 'Walk-ons']);
  await expect(rideCounts(debbie)).toHaveText(['20', '7']);

  await synced(mike);
  await expect(passNames(mike)).toHaveText(['Car', 'Walk-ons']);
  await expect(rideCounts(mike)).toHaveText(['20', '7']);
  await mike.locator('.pass-card', { hasText: 'Walk-ons' }).click();
  await expect(mike.locator('#log li')).toContainText('Debbie set the count to 7 (was 10)');

  checkMike();
  checkDebbie();
});

test('joining by pasting the invitation link', async ({ page: mike, browser }, testInfo) => {
  await mikesFamily(mike);
  const link = await inviteLink(mike);

  const { page: debbie, check } = await phone(browser, testInfo, 'Debbie');
  await openFamily(debbie);
  await debbie.click('#family-join');
  await expect(debbie.locator('#join-dialog')).toBeVisible();
  await expect(debbie.locator('#join-dialog label')).toContainText('Or paste the invitation link or recovery code');

  // Nothing, and something that isn't an invitation, are both turned down where they were typed.
  await debbie.click('#join-form button[type="submit"]');
  await expect(debbie.locator('#join-input-error')).toContainText('Paste the invitation link');
  await debbie.fill('#join-input', 'https://example.com/hello');
  await debbie.keyboard.press('Enter');
  await expect(debbie.locator('#join-input-error')).toContainText('That isn’t an invitation link or a recovery code.');
  await expect(debbie.locator('#join-input')).toHaveAttribute('aria-invalid', 'true');
  await expect(debbie.locator('#join-dialog')).toBeVisible();

  await debbie.fill('#join-input', `  ${link} `);
  await expect(debbie.locator('#join-input-error')).toHaveText('');
  await debbie.keyboard.press('Enter');
  await expect(debbie.locator('#join-confirm')).toBeVisible();
  await expect(debbie.locator('#join-dialog')).toBeHidden();
  await debbie.click('#join-yes');
  await expect(debbie.locator('#toast')).toContainText('You’ve joined the family.');
  await expect(debbie.locator('#family-active')).toBeVisible();
  await closeFamily(debbie);
  await expect(passNames(debbie)).toHaveText(['Car']);
  await expect(debbie.locator('#family-status')).toHaveText('Family · up to date');
  check();
});

test('scanning an invitation joins, from the Family page or the phone-to-phone scanner', async ({ page: mike, browser }, testInfo) => {
  await mikesFamily(mike);

  // From Family, Join a family.
  const first = await inviteLink(mike);
  const debbie = await phone(browser, testInfo, 'Debbie', [], (context) => fakeCamera(context, first));
  await openFamily(debbie.page);
  await debbie.page.click('#family-join');
  await debbie.page.click('#join-scan');
  await expect(debbie.page.locator('#join-confirm')).toBeVisible({ timeout: 15_000 });
  await expect(debbie.page.locator('#scan-dialog')).toBeHidden();
  await expect(debbie.page.locator('#join-dialog')).toBeHidden();
  // The camera is released.
  expect(await debbie.page.locator('#scan-video').evaluate((v: HTMLVideoElement) => v.srcObject)).toBeNull();
  await debbie.page.click('#join-yes');
  await expect(debbie.page.locator('#toast')).toContainText('You’ve joined the family.');
  await closeFamily(debbie.page);
  await expect(passNames(debbie.page)).toHaveText(['Car']);

  // From “Sync with another phone”, whose scanner is the same one.
  const second = await inviteLink(mike);
  const eve = await phone(browser, testInfo, 'Eve', [], (context) => fakeCamera(context, second));
  await eve.page.click('#sync-open');
  await eve.page.click('#sync-scan');
  await expect(eve.page.locator('#join-confirm')).toBeVisible({ timeout: 15_000 });
  await expect(eve.page.locator('#sync-dialog')).toBeHidden();
  await eve.page.click('#join-yes');
  await expect(eve.page.locator('#toast')).toContainText('You’ve joined the family.');
  await closeFamily(eve.page);
  await expect(passNames(eve.page)).toHaveText(['Car']);

  debbie.check();
  eve.check();
});

test('a phone-to-phone sync code scanned where an invitation was expected still copies the passes', async ({ page: mike, browser }, testInfo) => {
  await freshApp(mike);
  await addPass(mike, { number: CAR, name: 'Car' });
  await mike.click('#back');
  await mike.click('#sync-open');
  const code = await shownSyncLink(mike);

  const debbie = await phone(browser, testInfo, 'Debbie', [], (context) => fakeCamera(context, code));
  await openFamily(debbie.page);
  await debbie.page.click('#family-join');
  await debbie.page.click('#join-scan');
  await expect(debbie.page.locator('#toast')).toContainText('Added “Car” from Mike.', { timeout: 15_000 });
  await expect(debbie.page.locator('dialog[open]')).toHaveCount(0);
  // From the Family page, the passes that came in are shown on their own page.
  await expect(debbie.page.locator('#view-home')).toBeVisible();
  await expect(passNames(debbie.page)).toHaveText(['Car']);
  await expect(debbie.page.locator('#family-status')).toBeHidden(); // copied, not joined

  // Pasted instead, it is offered the usual way.
  const eve = await phone(browser, testInfo, 'Eve');
  await openFamily(eve.page);
  await eve.page.click('#family-join');
  await eve.page.fill('#join-input', code);
  await eve.page.keyboard.press('Enter');
  await expect(eve.page.locator('#receive-title')).toHaveText('Add passes from Mike?');
  await expect(eve.page.locator('#join-dialog')).toBeHidden();

  debbie.check();
  eve.check();
});

test('linked phones are listed by name, and a removed phone keeps its passes and is told', async ({ page: mike, context, browser }, testInfo) => {
  const checkMike = await failOnErrorsOrCsp(context);
  await mikesFamily(mike);
  // Debbie's phone will be refused by the server once it is removed.
  const { page: debbie, check: checkDebbie } = await joined(mike, browser, testInfo, 'Debbie', [refused(401)]);

  await syncNow(mike); // brings the name of Debbie's phone
  const phones = mike.locator('#family-phones li');
  await expect(mike.locator('#family-phones .phone-name')).toHaveText(['Mike', 'Debbie']);
  await expect(phones.nth(0)).toContainText('This phone');
  await expect(phones.nth(0)).toContainText('Set up family sharing');
  await expect(phones.nth(0).getByRole('button')).toHaveCount(0);
  await expect(phones.nth(1)).not.toContainText('This phone');
  await expect(phones.nth(1)).toContainText('Joined with an invitation');
  await expect(phones.nth(1)).toContainText('Last seen just now');

  // Asked first; “Keep” changes nothing.
  await phones.nth(1).getByRole('button', { name: 'Remove' }).click();
  const confirm = mike.locator('#confirm-dialog');
  await expect(confirm.locator('h1')).toHaveText('Remove Debbie’s phone from the family?');
  await expect(confirm.locator('p')).toHaveText('It keeps the passes it already has and stops getting changes.');
  await mike.click('#confirm-no');
  await expect(phones).toHaveCount(2);
  await phones.nth(1).getByRole('button', { name: 'Remove' }).click();
  await mike.click('#confirm-yes');
  await expect(phones).toHaveCount(1);
  await expect(mike.locator('#family-phones .phone-name')).toHaveText(['Mike']);
  await closeFamily(mike);

  // Debbie's phone finds out at its next sync (opening the app syncs).
  await debbie.reload();
  await expect(debbie.locator('#family-removed')).toContainText('This phone was removed from the family. Your passes are still on this phone.');
  await expect(debbie.locator('#family-status')).toBeHidden();
  await expect(passNames(debbie)).toHaveText(['Car']);

  // The Family page says the same, and “OK” puts the phone back where a phone with no family is.
  await openFamily(debbie);
  await expect(debbie.locator('#family-removed-note')).toContainText('This phone was removed from the family.');
  await expect(debbie.locator('#family-none')).toBeHidden();
  await expect(debbie.locator('#family-active')).toBeHidden();
  await debbie.click('#family-removed-note .removed-ok');
  await expect(debbie.locator('#family-removed-note')).toBeHidden();
  await expect(debbie.locator('#family-start')).toBeVisible();
  await expect(debbie.locator('#family-join')).toBeVisible();
  await closeFamily(debbie);
  await expect(debbie.locator('#family-removed')).toBeHidden();
  await expect(debbie.locator('#family-status')).toBeHidden();
  await expect(passNames(debbie)).toHaveText(['Car']);

  // What she does now stays on her phone.
  await debbie.locator('.pass-card').click();
  await debbie.click('#use');
  await expect(remaining(debbie)).toHaveText('19 rides');
  await synced(mike);
  await expect(rideCounts(mike)).toHaveText(['20']);

  checkMike();
  checkDebbie();
});

test('a recovery code is shown once, brings a new phone back in, and stops working when cancelled', async ({ page: mike, context, browser }, testInfo) => {
  const checkMike = await failOnErrorsOrCsp(context);
  await mikesFamily(mike);
  await openFamily(mike);
  await expect(mike.locator('#family-recovery-state')).toHaveText('None yet');
  await expect(mike.locator('#recovery-replace')).toBeHidden();
  await mike.click('#recovery-create');

  const dialog = mike.locator('#recovery-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('It won’t be shown again; if you lose it, make a new one, and the old one stops working.');
  const code = (await mike.locator('#recovery-code').textContent())!;
  expect(code).toMatch(/^[\w-]{43}\.[\w-]{22}$/);
  const link = decodePng(await mike.locator('#recovery-qr').screenshot());
  expect(link).toBe(`${new URL(mike.url()).origin}/app/#recover=${code}`);

  // It doesn't go away by accident: not with Esc, and not in a browser that closes the dialog anyway.
  await mike.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await dialog.evaluate((d: HTMLDialogElement) => d.close());
  await expect(dialog).toBeVisible();
  await expect(mike.locator('#recovery-code')).toHaveText(code);
  await expect(mike.locator('#recovery-note')).toBeVisible();

  // Printed, the page is the code and nothing else.
  await mike.emulateMedia({ media: 'print' });
  await expect(mike.locator('#recovery-dialog .print-title')).toHaveText('Family Passes recovery code');
  await expect(mike.locator('#recovery-date')).toHaveText(/^Created \w{3} \d{1,2}, \d{4}$/);
  await expect(mike.locator('#recovery-code')).toBeVisible();
  await expect(mike.locator('#recovery-qr')).toBeVisible();
  await expect(mike.locator('#recovery-done')).toBeHidden();
  await expect(mike.locator('#recovery-print')).toBeHidden();
  await expect(mike.locator('.app-header')).toBeHidden();
  await expect(mike.locator('#family-title')).toBeHidden();
  await mike.emulateMedia({ media: 'screen' });

  await mike.click('#recovery-done');
  await expect(dialog).toBeHidden();
  await expect(mike.locator('#recovery-code')).toHaveText('');
  await expect(mike.locator('#family-recovery-state')).toHaveText(/^Created \w{3} \d{1,2}, \d{4}$/);
  await expect(mike.locator('#recovery-create')).toBeHidden();
  await expect(mike.locator('#recovery-replace')).toBeVisible();

  // Mike's new phone opens the link.
  const replacement = await phone(browser, testInfo, 'Mike');
  await joinWith(replacement.page, link!, 'You’re back in the family.');
  await expect(passNames(replacement.page)).toHaveText(['Car']);
  expect(new URL(replacement.page.url()).hash).toBe('#/'); // nothing of the link is left in the address

  // Cancelled, the same link is refused, and so is the code typed in.
  await mike.click('#recovery-cancel');
  await expect(mike.locator('#confirm-dialog')).toContainText('The code stops working');
  await mike.click('#confirm-yes');
  await expect(mike.locator('#family-recovery-state')).toHaveText('None yet');
  await expect(mike.locator('#recovery-create')).toBeVisible();

  const late = await phone(browser, testInfo, 'Mike', [refused(403)]);
  await late.page.goto(link!);
  await late.page.click('#join-yes');
  await expect(late.page.locator('#join-status')).toHaveText('That recovery code no longer works. It was replaced or cancelled.');
  await late.page.click('#join-no');
  await openFamily(late.page);
  await late.page.click('#family-join');
  await late.page.fill('#join-input', code);
  await late.page.keyboard.press('Enter');
  await late.page.click('#join-yes');
  await expect(late.page.locator('#join-status')).toContainText('That code no longer works.');
  await expect(late.page.locator('#join-confirm')).toBeVisible();

  checkMike();
  replacement.check();
  late.check();
});

test('replacing the recovery code asks first, and the old code stops working', async ({ page: mike, browser }, testInfo) => {
  await mikesFamily(mike);
  await openFamily(mike);
  await mike.click('#recovery-create');
  const old = decodePng(await mike.locator('#recovery-qr').screenshot())!;
  await mike.click('#recovery-done');

  await mike.click('#recovery-replace');
  await expect(mike.locator('#confirm-dialog')).toContainText('the old one stops working');
  await mike.click('#confirm-yes');
  await expect(mike.locator('#recovery-dialog')).toBeVisible();
  const fresh = decodePng(await mike.locator('#recovery-qr').screenshot())!;
  expect(fresh).not.toBe(old);
  await mike.click('#recovery-done');

  const { page: late, check } = await phone(browser, testInfo, 'Mike', [refused(403)]);
  await late.goto(old);
  await late.click('#join-yes');
  await expect(late.locator('#join-status')).toHaveText('That recovery code no longer works. It was replaced or cancelled.');
  await late.click('#join-no');
  // A recovery code works more than once: here for the first time, and it would again.
  await joinWith(late, fresh, 'You’re back in the family.');
  await expect(passNames(late)).toHaveText(['Car']);
  check();
});

test('a ride used offline waits, and reaches the family when the phone is back online', async ({ page: mike, browser }, testInfo) => {
  await mikesFamily(mike);
  const { page: debbie, check } = await joined(mike, browser, testInfo, 'Debbie', OFFLINE_ERRORS);

  await debbie.context().setOffline(true);
  await debbie.locator('.pass-card').click();
  await debbie.click('#use');
  await expect(remaining(debbie)).toHaveText('19 rides');
  await debbie.click('#back');
  await expect(debbie.locator('#family-status')).toHaveText('Family · 1 change waiting — will send when online');

  // The Family page still opens. What needs the server says so, and offers to try again.
  await openFamily(debbie);
  await expect(debbie.locator('#family-sync-text')).toContainText('1 change waiting — will send when online');
  await expect(debbie.locator('#family-phones-error')).toContainText('Couldn’t reach the server.');
  await debbie.click('#family-phones-retry');
  await expect(debbie.locator('#family-phones-error')).toContainText('Couldn’t reach the server.');
  await debbie.click('#family-invite');
  await expect(debbie.locator('#family-invite-status')).toHaveText('Couldn’t reach the server.');
  await expect(debbie.locator('#invite-dialog')).toBeHidden();

  // Back online, the phone syncs by itself, and the list fills in without being asked.
  await debbie.context().setOffline(false);
  await expect(debbie.locator('#family-phones-error')).toBeHidden();
  await expect(debbie.locator('#family-phones .phone-name')).toHaveText(['Mike', 'Debbie']);
  await synced(debbie);
  await expect(debbie.locator('#family-status')).toHaveText('Family · up to date');

  await synced(mike);
  await expect(rideCounts(mike)).toHaveText(['19']);
  await mike.locator('.pass-card').click();
  await expect(mike.locator('#log li')).toContainText('Debbie used 1 ride');
  check();
});

test('leaving a family keeps the passes on the phone', async ({ page: mike, browser }, testInfo) => {
  await mikesFamily(mike);
  const { page: debbie, check } = await joined(mike, browser, testInfo, 'Debbie');

  await openFamily(debbie);
  await debbie.click('#family-leave');
  const confirm = debbie.locator('#confirm-dialog');
  await expect(confirm.locator('h1')).toHaveText('Leave this family?');
  await expect(confirm.locator('p')).toHaveText('Your passes stay on this phone. This phone stops sharing with the family.');
  await debbie.click('#confirm-no');
  await expect(debbie.locator('#family-active')).toBeVisible();
  await debbie.click('#family-leave');
  await debbie.click('#confirm-yes');
  await expect(debbie.locator('#family-none')).toBeVisible();
  await expect(debbie.locator('#family-start')).toBeVisible();
  await closeFamily(debbie);
  await expect(debbie.locator('#family-status')).toBeHidden();
  await expect(debbie.locator('#family-status')).toBeHidden();
  await expect(passNames(debbie)).toHaveText(['Car']);

  // Deleting a pass is this phone's business again.
  await debbie.locator('.pass-card').click();
  await debbie.click('#edit');
  await debbie.click('#pass-delete');
  await expect(debbie.locator('#delete-dialog')).toBeVisible();
  await expect(debbie.locator('#delete-family')).toBeHidden();
  await debbie.click('#delete-dialog button[value="delete"]');
  await expect(debbie.locator('#empty')).toBeVisible();

  // Mike still has the pass, and his list of phones no longer has hers.
  await syncNow(mike);
  await expect(mike.locator('#family-phones .phone-name')).toHaveText(['Mike']);
  await closeFamily(mike);
  await expect(passNames(mike)).toHaveText(['Car']);
  check();
});

test('restoring a backup file from the old app shares its passes with the family', async ({ page: mike, browser }, testInfo) => {
  await mikesFamily(mike);
  const { page: debbie, check } = await joined(mike, browser, testInfo, 'Debbie');

  // As the app wrote them before it had families: no "addedBy".
  const t0 = Date.UTC(2026, 9, 1, 17);
  const backup = {
    app: 'wsf-pass-manager',
    format: 1,
    exportedAt: '2026-11-01T00:00:00.000Z',
    passes: [
      {
        id: 'old-1',
        kind: 'passenger',
        name: 'Walk-ons',
        number: WALK,
        total: 10,
        expires: null,
        order: '',
        events: [{ at: t0 + 86_400_000, by: 'Mike', type: 'use', n: 2 }],
        createdAt: t0,
        editedAt: t0,
      },
    ],
  };
  const path = testInfo.outputPath('old-backup.json');
  writeFileSync(path, JSON.stringify(backup));

  await mike.click('#settings-open');
  await mike.setInputFiles('#backup-file', path);
  await expect(mike.locator('#toast')).toContainText('Backup restored: 1 added.');
  await expect(passNames(mike)).toHaveText(['Car', 'Walk-ons']);
  await synced(mike);
  await synced(debbie);
  await expect(passNames(debbie)).toHaveText(['Car', 'Walk-ons']);
  await expect(rideCounts(debbie)).toHaveText(['20', '8']);
  await debbie.locator('.pass-card', { hasText: 'Walk-ons' }).click();
  await expect(debbie.locator('#log li')).toContainText('Mike used 2 rides');
  await expect(debbie.locator('#log-added')).toContainText('Pass added');

  // The backup this app writes is still the old format, so it goes both ways.
  await mike.click('#settings-open');
  const [download] = await Promise.all([mike.waitForEvent('download'), mike.click('#export')]);
  const saved = testInfo.outputPath('new-backup.json');
  await download.saveAs(saved);
  const written = JSON.parse((await import('node:fs')).readFileSync(saved, 'utf8'));
  expect(written).toMatchObject({ app: 'wsf-pass-manager', format: 1 });
  expect(written.passes).toHaveLength(2);
  check();
});

test('a phone already in a family is told to leave it before joining another', async ({ page: mike, browser }, testInfo) => {
  await mikesFamily(mike);
  const link = await inviteLink(mike);

  // Debbie has a family of her own.
  const { page: debbie, check } = await phone(browser, testInfo, 'Debbie');
  await startFamily(debbie);
  await closeFamily(debbie);
  await debbie.goto(link);
  await expect(debbie.locator('#join-confirm')).toBeVisible();
  await expect(debbie.locator('#join-confirm-text')).toHaveText(
    'This phone is already in a family. To join another, leave this one first (Family → Leave this family).',
  );
  await expect(debbie.locator('#join-yes')).toBeHidden();
  await debbie.click('#join-no');
  await expect(debbie.locator('#join-confirm')).toBeHidden();
  expect(await storedPasses(debbie)).toHaveLength(0);
  expect(new URL(debbie.url()).hash).toBe('');

  // The invitation wasn't used: once she has left, it works.
  await openFamily(debbie);
  await debbie.click('#family-leave');
  await debbie.click('#confirm-yes');
  await expect(debbie.locator('#family-none')).toBeVisible();
  await closeFamily(debbie);
  await joinWith(debbie, link);
  await expect(passNames(debbie)).toHaveText(['Car']);
  check();
});

test('a link that is not a family link is refused, and leaves nothing in the address bar', async ({ page, context }) => {
  const check = await failOnErrorsOrCsp(context);
  await freshApp(page);
  await page.goto('./#join=not-an-invitation');
  await expect(page.locator('#toast')).toContainText('That isn’t a family link.');
  await expect(page.locator('#join-confirm')).toBeHidden();
  expect(new URL(page.url()).hash).toBe('');
  await page.goto('./#recover=also.not');
  await expect(page.locator('#toast')).toContainText('That isn’t a family link.');
  expect(new URL(page.url()).hash).toBe('');
  check();
});

test('on an iPhone in a browser tab, the confirmation warns that the home-screen app is separate', async ({ page: mike, browser }, testInfo) => {
  await mikesFamily(mike);
  const link = await inviteLink(mike);

  const context = await browser.newContext({
    ...testInfo.project.use,
    serviceWorkers: 'block',
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const check = await failOnErrorsOrCsp(context);
  const debbie = await context.newPage();
  await freshApp(debbie, 'Debbie');
  await debbie.goto(link);
  await expect(debbie.locator('#join-ios')).toContainText(
    'If you added Family Passes to your home screen, don’t join here — Safari keeps its own separate copy. Open Family Passes from the home screen, choose Family → Join a family, and scan the code or paste this link.',
  );
  await expect(debbie.locator('#join-yes')).toHaveText('Join here');

  // The link can be carried over to the app on the home screen.
  await debbie.click('#join-copy');
  await expect(debbie.locator('#join-status')).toContainText('Link copied');
  expect(await debbie.evaluate(() => navigator.clipboard.readText())).toBe(link);

  // Joining here is still allowed.
  await debbie.click('#join-yes');
  await expect(debbie.locator('#toast')).toContainText('You’ve joined the family.');
  await closeFamily(debbie);
  await expect(passNames(debbie)).toHaveText(['Car']);
  check();
});

test('the invitation counts down, can be copied and shared, and closes when the phone has joined', async ({ page: mike, context, browser }, testInfo) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  // Stand in for the phone's share sheet, which a desktop browser doesn't have.
  await context.addInitScript(() => {
    const shared: ShareData[] = [];
    (window as unknown as { shared: ShareData[] }).shared = shared;
    navigator.share = async (data?: ShareData) => {
      shared.push(data ?? {});
    };
  });
  const checkMike = await failOnErrorsOrCsp(context);
  await mikesFamily(mike);

  await openFamily(mike);
  await mike.click('#family-invite');
  const dialog = mike.locator('#invite-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Scan this with the other phone’s camera, or from Family Passes on that phone: Family → Join a family.');
  await expect(dialog).toContainText('Works once, for 24 hours.');
  await expect(mike.locator('#invite-countdown')).toHaveText('About 24 hours left.');
  const link = decodePng(await mike.locator('#invite-qr').screenshot())!;

  await mike.click('#invite-copy');
  await expect(mike.locator('#invite-status')).toContainText('Link copied');
  expect(await mike.evaluate(() => navigator.clipboard.readText())).toBe(link);
  await mike.click('#invite-share');
  await expect.poll(() => mike.evaluate(() => (window as unknown as { shared: ShareData[] }).shared.map((s) => s.url))).toEqual([link]);
  // The link is never put in a toast or a status line.
  await expect(mike.locator('#toast')).not.toContainText('join=');
  await expect(mike.locator('#invite-status')).not.toContainText('join=');

  // Debbie joins while the invitation is still on Mike's screen: it closes by itself.
  const debbie = await phone(browser, testInfo, 'Debbie');
  await joinWith(debbie.page, link);
  await expect(mike.locator('#toast')).toContainText('A new phone joined the family.', { timeout: 15_000 });
  await expect(dialog).toBeHidden();
  await expect(mike.locator('#family-phones .phone-name')).toHaveText(['Mike', 'Debbie']);
  // Nothing of the invitation is left in the page.
  await expect(mike.locator('#invite-qr svg')).toHaveCount(0);

  // An invitation that runs out says so, and offers another.
  await mike.clock.install();
  await mike.click('#family-invite');
  await expect(dialog).toBeVisible();
  await mike.clock.fastForward('24:00:01');
  await expect(mike.locator('#invite-expired')).toContainText('This invitation has expired.');
  await expect(mike.locator('#invite-live')).toBeHidden();
  await mike.click('#invite-new');
  await expect(mike.locator('#invite-live')).toBeVisible();
  await expect(mike.locator('#invite-countdown')).toHaveText('About 24 hours left.');
  expect(decodePng(await mike.locator('#invite-qr').screenshot())).not.toBe(link);

  checkMike();
  debbie.check();
});

test('a second tab on the same phone follows the first', async ({ page: one, context }) => {
  const check = await failOnErrorsOrCsp(context);
  await freshApp(one);
  await addPass(one, { number: CAR, name: 'Car' });
  await one.click('#back');
  const two = await context.newPage();
  await two.goto('./');
  await expect(passNames(two)).toHaveText(['Car']);
  await expect(two.locator('#family-status')).toBeHidden();

  // Started in one tab, the family shows in the other.
  await startFamily(one);
  await closeFamily(one);
  await expect(two.locator('#family-status')).toContainText('Family ·');
  await expect(two.locator('#family-status')).toBeVisible();

  // A ride in one tab shows in the other, and either tab can sync.
  await one.locator('.pass-card').click();
  await one.click('#use');
  await expect(rideCounts(two)).toHaveText(['19']);
  await synced(two);
  await expect(two.locator('#family-status')).toHaveText('Family · up to date');
  await synced(one);

  // Left in one tab, the other is out too.
  await openFamily(two);
  await two.click('#family-leave');
  await two.click('#confirm-yes');
  await expect(two.locator('#family-none')).toBeVisible();
  await expect(one.locator('#family-status')).toBeHidden();
  await expect(one.locator('#family-status')).toBeHidden();
  expect(await storedPasses(one)).toHaveLength(1);
  check();
});

test('a tour of the app breaks no Content-Security-Policy rule and logs no errors', async ({ page, context }, testInfo) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await fakeCamera(context, 'https://example.com/');
  const check = await failOnErrorsOrCsp(context);
  await freshApp(page);
  await expect(page).toHaveTitle('Family Passes');
  await expect(page.locator('.brand-name')).toHaveText('Family Passes');

  // A pass by pasting its number; its code full screen.
  await addPass(page, { number: CAR, name: 'Car' });
  expect(await scanShownCode(page)).toBe(CAR);
  await expect(page).toHaveTitle('Car · Family Passes');

  // A pass read from an image (text recognition runs WebAssembly in a worker).
  const shot = await passScreenshot(page, testInfo, 'walk.png', { number: WALK, title: 'Mu-Cl Adult<br>10 Ride', expires: '01/05/27', order: '20261204-12345678' });
  await page.click('#back');
  await page.click('#add-open');
  await page.setInputFiles('#image-file', shot);
  await expect(page.locator('#import-status')).toContainText('Read the pass from the image', { timeout: 20_000 });
  await page.click('#pass-save');
  await expect(remaining(page)).toHaveText('10 rides');
  // The day it was bought comes from the order number.
  await expect(page.locator('#bought')).toHaveText('Bought Dec 4, 2026');
  await expect(page.locator('#log-added')).toContainText('Mike added this pass');

  // A pass from an Apple Wallet file.
  await page.click('#back');
  await page.click('#add-open');
  await page.setInputFiles('#wallet-file', await walletFile({ number: TRUCK, title: "Mu-Cl Vehicle U22' 20 Ride", expires: '02/20/27' }));
  await expect(page.locator('#import-status')).toContainText('Read the pass from the Apple Wallet file');
  await page.click('#pass-save');
  expect(await scanShownCode(page)).toBe(TRUCK);
  await page.click('#use');
  await page.click('#back');

  // The phone-to-phone code and the camera scanner.
  await page.click('#sync-open');
  expect(await shownSyncLink(page)).toContain('/app/#sync=');
  await page.click('#sync-scan');
  await expect(page.locator('#scan-status')).toContainText('isn’t a Family Passes code', { timeout: 15_000 });
  await page.click('#scan-close');
  await page.click('#sync-dialog button:has-text("Done")');

  // Settings, and from there the Family page and everything it opens.
  await page.click('#settings-open');
  await expect(page.locator('#about-link')).toHaveAttribute('href', '/');
  await expect(page.locator('#about-link')).toHaveText('About Family Passes');
  await page.click('#settings-family');
  await expect(page.locator('#settings-dialog')).toBeHidden();
  await expect(page.locator('#view-family')).toBeVisible();
  await page.click('#family-join');
  await page.click('#join-scan');
  await expect(page.locator('#scan-status')).toContainText('isn’t a Family Passes code', { timeout: 15_000 });
  await page.click('#scan-close');
  await page.click('#join-close');
  // Inviting the family turns sharing on and shows the first invitation.
  await page.click('#family-start');
  await expect(page.locator('#invite-dialog')).toBeVisible();
  expect(decodePng(await page.locator('#invite-qr').screenshot())).toContain('/app/#join=');
  await page.click('#invite-copy');
  await expect(page.locator('#invite-status')).toContainText('Link copied');
  await page.click('#invite-dialog button:has-text("Done")');
  await page.click('#recovery-create');
  await expect(page.locator('#recovery-dialog')).toBeVisible();
  await page.click('#recovery-copy');
  await expect(page.locator('#recovery-status')).toContainText('Copied');
  await page.click('#recovery-done');
  await syncNow(page);
  await closeFamily(page);
  await expect(page.locator('#family-status')).toHaveText('Family · up to date');
  check();
});

test('the landing page opens the app, and passes a family link on to it', async ({ page, context }) => {
  const check = await failOnErrorsOrCsp(context);
  await page.goto('/');
  await expect(page).toHaveTitle('Family Passes — your family’s passes on every phone');
  await expect(page.locator('h1')).toHaveText('Your family’s passes, on every phone');
  await page.getByRole('link', { name: 'Open the app' }).first().click();
  await expect(page).toHaveURL(/\/app\/$/);
  await expect(page.locator('#app-version')).toHaveText(/^v\d+\.\d+\.\d+$/);
  await expect(page.locator('.brand-name')).toHaveText('Family Passes');

  // A link without "app/" still reaches the app. This phone is new, so it is asked its name first.
  // (A made-up invitation: opening one asks the server nothing.)
  const payload = `${'k'.repeat(43)}.${'c'.repeat(22)}`;
  await page.goto(`/#join=${payload}`);
  await expect(page).toHaveURL(/\/app\/$/);
  await expect(page.locator('#name-dialog')).toBeVisible();
  await expect(page.locator('#join-confirm')).toBeHidden();
  await page.fill('#name-input', 'Debbie');
  await page.keyboard.press('Enter');
  await expect(page.locator('#join-confirm')).toBeVisible();
  await expect(page.locator('#join-confirm')).toContainText('Join this family?');
  await page.click('#join-no');
  await expect(page.locator('#family-status')).toBeHidden();
  check();
});
