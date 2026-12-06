import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';
import { addPass, CAR, closeFamily, failOnErrorsOrCsp, familyPhone, freshApp, inviteLink, joinWith, shownSyncLink, startFamily, storedPasses, syncNow, WALK } from './helpers';

// The PIN lock (src/lock.ts, src/lockui.ts). Where time matters the tests drive the page's clock.
// (Plain ASCII titles: one names the output folder, and Chromium can't read files from some non-ASCII paths.)

const PIN = '4821';
/** A name that appears nowhere on the lock screen, so finding it there means the pass got through. */
const NAME = 'Commuter car';

const HINT_OFF =
  'Asks for a PIN each time Family Passes is opened, to keep other people who use this phone out of your passes. The PIN is only for this phone: it isn’t shared with your family.';
const HINT_ON = 'PIN lock is on. Family Passes asks for your PIN each time it is opened, and when you come back to it after more than a minute.';

const lockScreen = (page: Page) => page.locator('#lock-dialog');
const lockMessage = (page: Page) => page.locator('#lock-message');
const passNames = (page: Page) => page.locator('.pass-card-name');

/** The lock's stored record, as it is in the phone's storage. */
function storedLock(page: Page): Promise<{ salt: string; hash: string; iterations: number; fails: number; until: number } | null> {
  return page.evaluate(() => JSON.parse(localStorage.getItem('family.lock.v1') ?? 'null'));
}

/** Set a PIN in Settings, on a phone that has none. Ends where it started. */
async function setPin(page: Page, pin = PIN): Promise<void> {
  await page.click('#settings-open');
  await page.click('#pin-set');
  await page.fill('#pin-new', pin);
  await page.fill('#pin-again', pin);
  await page.click('#pin-save');
  await expect(page.locator('#pin-dialog')).toBeHidden();
  await expect(page.locator('#toast')).toContainText('PIN lock is on.');
  await page.click('#settings-dialog button:has-text("Done")');
  await expect(page.locator('#settings-dialog')).toBeHidden();
}

/** The seconds the lock screen says are left to wait. */
async function waitSeconds(page: Page): Promise<number> {
  const said = /^Too many wrong tries\. Try again in (\d+) seconds?\.$/.exec((await lockMessage(page).textContent()) ?? '');
  return said ? Number(said[1]) : NaN;
}

async function tryPin(page: Page, pin: string): Promise<void> {
  await page.fill('#lock-pin', pin);
  await page.click('#lock-unlock');
}

/** Send a PIN with the keypad's own key: what is left to do while the button shows as unavailable. */
async function enterPin(page: Page, pin: string): Promise<void> {
  await page.fill('#lock-pin', pin);
  await page.keyboard.press('Enter');
}

async function unlock(page: Page, pin = PIN): Promise<void> {
  await tryPin(page, pin);
  await expect(lockScreen(page)).toBeHidden();
}

/**
 * The app is locked, and nothing of it can be seen, reached or read out: the lock screen is the
 * only thing drawn, and neither the pass's name nor its number is in what the page shows or in
 * what it offers a screen reader.
 */
async function expectLocked(page: Page, secrets: string[] = [NAME, CAR, CAR.slice(0, 4)]): Promise<void> {
  await expect(lockScreen(page)).toBeVisible();
  await expect(page).toHaveTitle('Family Passes');
  for (const part of ['.app-header', 'main', '#pass-list', '#view-pass', '#qr', '#number', '.app-footer', '#toast']) {
    await expect(page.locator(part), part).toBeHidden();
  }
  // No other dialog is drawn, whether or not one is open underneath.
  const drawn = await page.locator('dialog:not(#lock-dialog)').evaluateAll((all) => all.filter((d) => d.checkVisibility()).map((d) => d.id));
  expect(drawn, 'dialogs drawn behind the lock').toEqual([]);
  // The page is out of reach: what is on top at any point of the screen is the lock screen.
  const onTop = await page.evaluate(() => {
    const at = (x: number, y: number) => document.elementFromPoint(x, y)?.closest('dialog')?.id;
    return [at(5, 5), at(innerWidth / 2, innerHeight / 2), at(innerWidth - 5, innerHeight - 5)];
  });
  expect(onTop).toEqual(['lock-dialog', 'lock-dialog', 'lock-dialog']);
  const shown = await page.evaluate(() => document.body.innerText);
  const readOut = await page.locator('body').ariaSnapshot();
  expect(readOut).toContain('Family Passes');
  for (const secret of secrets) {
    expect(shown, `shown: ${secret}`).not.toContain(secret);
    expect(readOut, `read out: ${secret}`).not.toContain(secret);
  }
}

/** Put the app out of view or bring it back, as switching apps on a phone does. */
async function setVisible(page: Page, visible: boolean): Promise<void> {
  await page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, visible ? 'visible' : 'hidden');
}

/** Stand in for the screen wake lock, counting how many are held. */
async function countWakeLocks(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    const w = window as unknown as { __wakeLocks: number };
    w.__wakeLocks = 0;
    const request = async () => {
      w.__wakeLocks++;
      const sentinel = {
        released: false,
        release: async () => {
          if (!sentinel.released) w.__wakeLocks--;
          sentinel.released = true;
        },
      };
      return sentinel;
    };
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request } });
  });
}
const wakeLocks = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as { __wakeLocks: number }).__wakeLocks);

test('a PIN is set in Settings, and from then on the app opens locked', async ({ page, context }) => {
  const check = await failOnErrorsOrCsp(context);
  await freshApp(page);
  await addPass(page, { number: CAR, name: NAME });

  // Settings says what the lock does, and offers to set one.
  await page.click('#settings-open');
  await expect(page.locator('#settings-dialog h2', { hasText: 'PIN lock' })).toBeVisible();
  await expect(page.locator('#pin-hint')).toHaveText(HINT_OFF);
  await expect(page.locator('#pin-set')).toBeVisible();
  await expect(page.locator('#pin-change')).toBeHidden();
  await expect(page.locator('#pin-off')).toBeHidden();
  await page.click('#pin-set');
  const dialog = page.locator('#pin-dialog');
  await expect(dialog.locator('h1')).toHaveText('Set a PIN');
  await expect(page.locator('#pin-current')).toBeHidden();
  await expect(page.locator('#pin-new')).toBeFocused();
  await expect(page.locator('#pin-warning')).toHaveText('If you forget your PIN, the only way back in is to erase this phone’s copy of the passes and start again.');
  // The fields bring up the numeric keypad and don't show what is typed.
  for (const id of ['#pin-new', '#pin-again', '#lock-pin', '#pin-current']) {
    await expect(page.locator(id)).toHaveAttribute('inputmode', 'numeric');
    expect(await page.locator(id).evaluate((el) => el.getAttribute('type') === 'password' || getComputedStyle(el).getPropertyValue('-webkit-text-security') === 'disc'), `${id} hides what is typed`).toBe(true);
  }

  // Too short, not digits, and two that differ are all refused, and say why.
  await page.fill('#pin-new', '482');
  await page.fill('#pin-again', '482');
  await page.click('#pin-save');
  await expect(page.locator('#pin-new-error')).toHaveText('Use at least 4 digits.');
  await expect(page.locator('#pin-new')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#pin-new')).toBeFocused();
  await page.fill('#pin-new', '48a1');
  await expect(page.locator('#pin-new-error')).toHaveText(''); // gone as soon as it is being put right
  await page.fill('#pin-again', '48a1');
  await page.keyboard.press('Enter');
  await expect(page.locator('#pin-new-error')).toHaveText('Use digits only.');
  await page.fill('#pin-new', PIN);
  await page.fill('#pin-again', '4822');
  await page.click('#pin-save');
  await expect(page.locator('#pin-again-error')).toHaveText('The two PINs don’t match. Type the same PIN again.');
  await expect(page.locator('#pin-again')).toBeFocused();
  await expect(dialog).toBeVisible();
  expect(await storedLock(page)).toBeNull();

  // The same PIN twice sets it.
  await page.fill('#pin-again', PIN);
  await page.click('#pin-save');
  await expect(dialog).toBeHidden();
  await expect(page.locator('#toast')).toContainText('PIN lock is on.');
  await expect(page.locator('#pin-hint')).toHaveText(HINT_ON);
  await expect(page.locator('#pin-set')).toBeHidden();
  await expect(page.locator('#pin-change')).toBeVisible();
  await expect(page.locator('#pin-off')).toBeVisible();
  // What is kept is a salt and a hash, not the PIN.
  const record = await storedLock(page);
  expect(record).toMatchObject({ iterations: 600_000, fails: 0, until: 0 });
  expect(record!.salt).toMatch(/^[\w-]{22}$/);
  expect(record!.hash).toMatch(/^[\w-]{43}$/);
  expect(JSON.stringify(record)).not.toContain(PIN);
  await page.click('#settings-dialog button:has-text("Done")');

  // Setting it doesn't lock the app there and then.
  await expect(lockScreen(page)).toBeHidden();
  await expect(page.locator('#number')).toBeVisible();

  // Opened again, the app is locked. The pass that the address names is nowhere in the page.
  await page.reload();
  await expectLocked(page);
  await expect(page.locator('#lock-pin')).toBeFocused();
  await expect(page.locator('#lock-unlock')).toHaveText('Unlock');
  await expect(lockScreen(page).locator('h1')).toHaveText('Family Passes');
  await expect(lockScreen(page).locator('img')).toBeVisible();
  const html = await page.content();
  expect(html).not.toContain(NAME);
  expect(html).not.toContain(CAR);
  expect(html).not.toContain('1234 5678');

  // Esc doesn't dismiss it, however often.
  for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
  await expectLocked(page);

  // Nothing typed, or something that isn't a PIN, is not counted as a try.
  await page.click('#lock-unlock');
  await expect(lockMessage(page)).toHaveText('Enter your PIN.');
  await tryPin(page, '12');
  await expect(lockMessage(page)).toHaveText('A PIN is 4 to 12 digits.');
  expect(await storedLock(page)).toMatchObject({ fails: 0 });

  // A wrong PIN says so, and the field is cleared for the next try.
  await tryPin(page, '0000');
  await expect(lockMessage(page)).toHaveText('Wrong PIN. Try again.');
  await expect(page.locator('#lock-pin')).toHaveValue('');
  await expect(page.locator('#lock-pin')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#lock-pin')).toBeFocused();
  await expect(page.locator('#lock-live')).toHaveText('Wrong PIN. Try again.');
  expect(await storedLock(page)).toMatchObject({ fails: 1 });
  await expectLocked(page);

  // The right PIN, sent with the keypad's own key, opens the app where it was.
  await page.fill('#lock-pin', PIN);
  await page.keyboard.press('Enter');
  await expect(lockScreen(page)).toBeHidden();
  await expect(page.locator('#pass-name')).toHaveText(NAME);
  await expect(page.locator('#number')).toHaveText('1234 5678 9012 3456 7890 12');
  await expect(page).toHaveTitle(`${NAME} · Family Passes`);
  expect(await storedLock(page)).toMatchObject({ fails: 0, until: 0 });
  check();
});

test('five wrong tries bring a wait that doubles and survives a reload', async ({ page, context }) => {
  const check = await failOnErrorsOrCsp(context);
  await page.clock.install();
  await freshApp(page);
  await addPass(page, { number: CAR, name: NAME });
  await setPin(page);
  await page.reload();
  await expectLocked(page);

  for (let i = 1; i <= 4; i++) {
    await tryPin(page, `000${i}`);
    await expect(lockMessage(page)).toHaveText('Wrong PIN. Try again.');
    await expect.poll(async () => (await storedLock(page))?.fails).toBe(i);
  }
  await tryPin(page, '0005');
  await expect(lockMessage(page)).toHaveText(/^Too many wrong tries\. Try again in (30|29|28) seconds\.$/);
  await expect(page.locator('#lock-unlock')).toHaveAttribute('aria-disabled', 'true');
  await expect(page.locator('#lock-live')).toHaveText(/^Wrong PIN\. Too many wrong tries\. Try again in \d+ seconds\.$/);
  const waiting = await storedLock(page);
  expect(waiting).toMatchObject({ fails: 5 });
  expect(waiting!.until - (await page.evaluate(() => Date.now()))).toBeGreaterThan(20_000);

  // Even the right PIN is refused during the wait, and isn't counted.
  await enterPin(page, PIN);
  await expect(lockMessage(page)).toHaveText(/^Too many wrong tries\. Try again in \d+ seconds\.$/);
  await expect(page.locator('#lock-pin')).toHaveValue('');
  await expectLocked(page);
  expect(await storedLock(page)).toMatchObject({ fails: 5, until: waiting!.until });

  // Opening the app again doesn't get round the wait.
  await page.reload();
  await expectLocked(page);
  await expect(lockMessage(page)).toHaveText(/^Too many wrong tries\. Try again in \d+ seconds\.$/);
  await enterPin(page, PIN);
  await expectLocked(page);

  // The wait counts down, and when it is over a try is accepted again.
  await page.clock.fastForward(10_000);
  await expect.poll(() => waitSeconds(page)).toBeLessThanOrEqual(20);
  await page.clock.fastForward(21_000);
  await expect(lockMessage(page)).toHaveText('');
  await expect(page.locator('#lock-unlock')).not.toHaveAttribute('aria-disabled', 'true');
  await expect(page.locator('#lock-live')).toHaveText('You can try again now.');

  // One more wrong try, and the wait is twice as long.
  await tryPin(page, '0006');
  await expect(lockMessage(page)).toHaveText(/^Too many wrong tries\. Try again in (1 minute|5\d seconds)\.$/);
  expect(await storedLock(page)).toMatchObject({ fails: 6 });
  await page.clock.fastForward(45_000);
  await expect.poll(() => waitSeconds(page)).toBeLessThanOrEqual(15);
  await page.clock.fastForward(16_000);
  await expect(lockMessage(page)).toHaveText('');

  // The right PIN opens the app and starts the count again.
  await unlock(page);
  await expect(page.locator('#pass-name')).toHaveText(NAME);
  expect(await storedLock(page)).toMatchObject({ fails: 0, until: 0 });
  check();
});

test('the app locks again after more than a minute out of view, and hides a dialog that was open', async ({ page, context }) => {
  const check = await failOnErrorsOrCsp(context);
  await countWakeLocks(context);
  await page.clock.install();
  await freshApp(page);
  await addPass(page, { number: CAR, name: NAME });
  await setPin(page);
  // A pass on screen keeps the screen on.
  await expect.poll(() => wakeLocks(page)).toBe(1);

  // Under a minute away: still open.
  await setVisible(page, false);
  await page.clock.fastForward(55_000);
  await setVisible(page, true);
  await expect(page.locator('#number')).toBeVisible();
  await expect(lockScreen(page)).toBeHidden();
  await expect.poll(() => wakeLocks(page)).toBe(1);

  // A dialog with the pass's number in it is open, with a change not yet saved.
  await page.click('#edit');
  await expect(page.locator('#f-number')).toHaveValue(CAR);
  await page.fill('#f-name', 'Renamed');

  // More than a minute away: locked, the dialog hidden with everything else, the screen not kept on.
  await setVisible(page, false);
  await page.clock.fastForward(61_000);
  await setVisible(page, true);
  await expectLocked(page);
  await expect(page.locator('#pass-dialog')).toBeHidden();
  await expect(page.locator('#f-number')).toBeHidden();
  expect(await wakeLocks(page)).toBe(0);
  await expect(page.locator('#lock-pin')).toBeFocused();

  // A dialog that something opens while the app is locked stays hidden too, and the lock screen
  // stays on top, where it can be used.
  await page.evaluate(() => (document.getElementById('settings-dialog') as HTMLDialogElement).showModal());
  await expectLocked(page);
  await tryPin(page, '0000');
  await expect(lockMessage(page)).toHaveText('Wrong PIN. Try again.');
  // Nor does closing every dialog, as the scanner does when it has read a code, open the app.
  await page.evaluate(() => {
    for (const open of [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].reverse()) open.close();
  });
  await expectLocked(page);
  // A message raised meanwhile isn't shown on the lock screen.
  await page.evaluate(() => document.getElementById('toast')!.showPopover());
  await expectLocked(page);
  await page.evaluate(() => document.getElementById('toast')!.hidePopover());

  // The right PIN brings the app back, and the screen is kept on again.
  await unlock(page);
  await expect(page.locator('#number')).toBeVisible();
  await expect(page).toHaveTitle(`${NAME} · Family Passes`);
  await expect.poll(() => wakeLocks(page)).toBe(1);

  // A dialog left open behind the lock is there again afterwards, with what was typed in it.
  await page.click('#edit');
  await page.fill('#f-name', 'Renamed');
  await setVisible(page, false);
  await page.clock.fastForward(5 * 60_000);
  await setVisible(page, true);
  await expectLocked(page);
  await unlock(page);
  await expect(page.locator('#pass-dialog')).toBeVisible();
  await expect(page.locator('#f-name')).toHaveValue('Renamed');
  await expect(page.locator('#f-number')).toHaveValue(CAR);
  await page.click('#pass-save');
  await expect(page.locator('#pass-name')).toHaveText('Renamed');

  // A page kept by the browser for the back button locks the same way when it is shown again.
  // This time the form for a new pass is open behind the lock.
  await page.click('#back');
  await page.click('#add-open');
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  await page.clock.fastForward(61_000);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })));
  await expectLocked(page, ['Renamed', CAR]);
  // A picture pasted at the lock screen doesn't start reading a pass into that form.
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(8)], 'pass.png', { type: 'image/png' }));
    document.getElementById('lock-pin')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await unlock(page);
  await expect(page.locator('#pass-dialog')).toBeVisible();
  await expect(page.locator('#import-status')).toBeHidden();
  await page.click('#pass-cancel');
  await expect(passNames(page)).toHaveText(['Renamed']);
  check();
});

test('changing the PIN and turning the lock off both ask for the current PIN', async ({ page, context }) => {
  const check = await failOnErrorsOrCsp(context);
  await freshApp(page);
  await addPass(page, { number: CAR, name: NAME });
  await page.click('#back');
  await setPin(page);
  const before = await storedLock(page);

  // Change: the wrong current PIN is refused, and nothing changes.
  await page.click('#settings-open');
  await page.click('#pin-change');
  const dialog = page.locator('#pin-dialog');
  await expect(dialog.locator('h1')).toHaveText('Change PIN');
  await expect(page.locator('#pin-current')).toBeFocused();
  await page.fill('#pin-current', '0000');
  await page.fill('#pin-new', '975310');
  await page.fill('#pin-again', '975310');
  await page.click('#pin-save');
  await expect(page.locator('#pin-current-error')).toHaveText('Wrong PIN. Try again.');
  await expect(page.locator('#pin-current')).toHaveValue('');
  await expect(dialog).toBeVisible();
  expect(await storedLock(page)).toMatchObject({ hash: before!.hash, fails: 1 });
  // A new PIN that won't do is caught before the current one is checked.
  await page.fill('#pin-current', PIN);
  await page.fill('#pin-again', '975311');
  await page.click('#pin-save');
  await expect(page.locator('#pin-again-error')).toHaveText('The two PINs don’t match. Type the same PIN again.');
  await page.fill('#pin-again', '975310');
  await page.click('#pin-save');
  await expect(dialog).toBeHidden();
  await expect(page.locator('#toast')).toContainText('PIN changed.');
  const after = await storedLock(page);
  expect(after).toMatchObject({ fails: 0, until: 0 });
  expect(after!.hash).not.toBe(before!.hash);
  expect(after!.salt).not.toBe(before!.salt);
  await page.click('#settings-dialog button:has-text("Done")');

  // The old PIN no longer opens the app; the new one does.
  await page.reload();
  await expectLocked(page);
  await tryPin(page, PIN);
  await expect(lockMessage(page)).toHaveText('Wrong PIN. Try again.');
  await unlock(page, '975310');
  await expect(passNames(page)).toHaveText([NAME]);

  // Turn off: asks for the PIN, and only that.
  await page.click('#settings-open');
  await page.click('#pin-off');
  await expect(dialog.locator('h1')).toHaveText('Turn off PIN lock');
  await expect(page.locator('#pin-current')).toBeVisible();
  await expect(page.locator('#pin-new')).toBeHidden();
  await expect(page.locator('#pin-again')).toBeHidden();
  await expect(page.locator('#pin-warning')).toBeHidden();
  await page.click('#pin-save');
  await expect(page.locator('#pin-current-error')).toHaveText('Enter your current PIN.');
  await page.fill('#pin-current', PIN);
  await page.click('#pin-save');
  await expect(page.locator('#pin-current-error')).toHaveText('Wrong PIN. Try again.');
  expect(await storedLock(page)).not.toBeNull();
  // Cancel leaves the lock on.
  await page.click('#pin-cancel');
  await expect(dialog).toBeHidden();
  await expect(page.locator('#pin-off')).toBeVisible();
  await page.click('#pin-off');
  await page.fill('#pin-current', '975310');
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.locator('#toast')).toContainText('PIN lock is off.');
  await expect(page.locator('#pin-hint')).toHaveText(HINT_OFF);
  await expect(page.locator('#pin-set')).toBeVisible();
  await expect(page.locator('#pin-off')).toBeHidden();
  expect(await storedLock(page)).toBeNull();
  await page.click('#settings-dialog button:has-text("Done")');

  // The app opens without asking.
  await page.reload();
  await expect(passNames(page)).toHaveText([NAME]);
  await expect(lockScreen(page)).toBeHidden();
  check();
});

test('wrong tries in Settings count too, and bring the same wait', async ({ page, context }) => {
  const check = await failOnErrorsOrCsp(context);
  await page.clock.install();
  await freshApp(page);
  await setPin(page);
  await page.click('#settings-open');
  await page.click('#pin-off');
  for (let i = 1; i <= 5; i++) {
    await page.fill('#pin-current', `000${i}`);
    await page.click('#pin-save');
    await expect(page.locator('#pin-current-error')).toHaveText(i < 5 ? 'Wrong PIN. Try again.' : /^Wrong PIN\. Too many wrong tries\. Try again in \d+ seconds\.$/);
    await expect(page.locator('#pin-save')).not.toHaveAttribute('aria-disabled', 'true');
  }
  // The right PIN has to wait as well.
  await page.fill('#pin-current', PIN);
  await page.click('#pin-save');
  await expect(page.locator('#pin-current-error')).toHaveText(/^Too many wrong tries\. Try again in \d+ seconds\.$/);
  expect(await storedLock(page)).toMatchObject({ fails: 5 });
  await page.clock.fastForward(31_000);
  await page.fill('#pin-current', PIN);
  await page.click('#pin-save');
  await expect(page.locator('#toast')).toContainText('PIN lock is off.');
  expect(await storedLock(page)).toBeNull();
  check();
});

test('a forgotten PIN: the phone is erased and the app starts again', async ({ page, context }) => {
  const check = await failOnErrorsOrCsp(context);
  await freshApp(page);
  await addPass(page, { number: CAR, name: NAME });
  await setPin(page);
  await page.reload();
  await expectLocked(page);

  // The way out explains what it costs, and asks before doing it.
  await page.click('#lock-forgot-open');
  const forgot = page.locator('#lock-forgot');
  await expect(forgot.locator('h2')).toHaveText('Forgot your PIN?');
  await expect(forgot.locator('p:not([hidden])')).toHaveText([
    'There is no way to look it up or reset it. The only way back in is to erase this phone’s copy of the passes and start again.',
    'Passes that the rest of your family has are not affected. They come back when this phone joins the family again, with an invitation or the recovery code.',
    'Passes that only this phone had are gone, unless you saved a backup file.',
  ]);
  await expect(page.locator('#lock-form')).toBeHidden();
  await expect(page.locator('#lock-forgot-back')).toBeFocused(); // the safe choice
  await expectLocked(page);

  // “Go back” changes nothing.
  await page.click('#lock-forgot-back');
  await expect(forgot).toBeHidden();
  await expect(page.locator('#lock-pin')).toBeFocused();
  expect(await storedPasses(page)).toHaveLength(1);

  // Erasing removes everything the app stored and starts it again at its first page, as new.
  await page.click('#lock-forgot-open');
  await page.click('#lock-erase');
  await expect(page.locator('#name-dialog')).toBeVisible();
  await expect(page).toHaveURL(/\/app\/$/);
  await expect(lockScreen(page)).toBeHidden();
  expect(await page.evaluate(() => localStorage.length)).toBe(0);
  await page.fill('#name-input', 'Mike');
  await page.keyboard.press('Enter');
  await expect(page.locator('#empty')).toBeVisible();
  await expect(passNames(page)).toHaveCount(0);
  await page.click('#settings-open');
  await expect(page.locator('#pin-set')).toBeVisible();
  check();
});

test('a forgotten PIN in a family: the phone leaves, the family keeps its passes, and they come back on joining again', async ({ page: mike, context, browser }, testInfo) => {
  const checkMike = await failOnErrorsOrCsp(context);
  await freshApp(mike);
  await addPass(mike, { number: CAR, name: 'Car' });
  await startFamily(mike);
  await closeFamily(mike);
  let checkDebbie = () => {};
  const debbie = await familyPhone(mike, browser, testInfo, 'Debbie', async (c) => {
    checkDebbie = await failOnErrorsOrCsp(c);
  });
  await expect(passNames(debbie)).toHaveText(['Car']);
  // A pass Debbie added, which the family has too by now.
  await addPass(debbie, { number: WALK, kind: 'passenger', name: 'Walk-ons' });
  await debbie.click('#back');
  await syncNow(debbie);
  await closeFamily(debbie);
  await syncNow(mike);
  await expect(mike.locator('#family-phones .phone-name')).toHaveText(['Mike', 'Debbie']);
  await closeFamily(mike);
  await expect(passNames(mike)).toHaveText(['Car', 'Walk-ons']);

  // Debbie sets a PIN, forgets it, and erases her phone.
  await setPin(debbie);
  await debbie.reload();
  await expectLocked(debbie, ['Car', 'Walk-ons', CAR, WALK, 'Family ·']);
  await debbie.click('#lock-forgot-open');
  await debbie.click('#lock-erase');
  await expect(debbie.locator('#name-dialog')).toBeVisible();
  expect(await debbie.evaluate(() => localStorage.length)).toBe(0);

  // The family still has every pass, and Debbie's phone is no longer one of its phones.
  await syncNow(mike);
  await expect(mike.locator('#family-phones .phone-name')).toHaveText(['Mike']);
  await closeFamily(mike);
  await expect(passNames(mike)).toHaveText(['Car', 'Walk-ons']);
  await expect(mike.locator('.pass-card-count strong')).toHaveText(['20', '10']);
  expect(await storedPasses(mike)).toHaveLength(2);

  // Debbie's phone starts as new, and joining again with an invitation brings the passes back.
  await debbie.fill('#name-input', 'Debbie');
  await debbie.keyboard.press('Enter');
  await expect(debbie.locator('#empty')).toBeVisible();
  await expect(debbie.locator('#family-status')).toBeHidden();
  await joinWith(debbie, await inviteLink(mike));
  await expect(passNames(debbie)).toHaveText(['Car', 'Walk-ons']);
  await syncNow(mike);
  await closeFamily(mike);
  await expect(passNames(mike)).toHaveText(['Car', 'Walk-ons']);
  checkMike();
  checkDebbie();
});

test('a forgotten PIN when the server does not answer: the phone is still erased, and the family keeps its passes', async ({ page: mike, context, browser }, testInfo) => {
  const checkMike = await failOnErrorsOrCsp(context);
  await freshApp(mike);
  await addPass(mike, { number: CAR, name: 'Car' });
  await startFamily(mike);
  await closeFamily(mike);
  let checkDebbie = () => {};
  const debbie = await familyPhone(mike, browser, testInfo, 'Debbie', async (c) => {
    // Requests that never got an answer are cut off when the app restarts.
    checkDebbie = await failOnErrorsOrCsp(c, [/Failed to load resource/]);
  });
  await setPin(debbie);
  await debbie.reload();
  await expectLocked(debbie, ['Car', CAR]);

  // From here on the server takes Debbie's requests and never answers them.
  await debbie.context().route('**/api/**', () => {});
  await debbie.click('#lock-forgot-open');
  await debbie.click('#lock-erase');
  await expect(debbie.locator('#lock-erase-status')).toHaveText('Erasing…');
  await expect(debbie.locator('#lock-erase')).toHaveAttribute('aria-disabled', 'true');
  // It gives up on leaving the family after five seconds, and erases all the same.
  await expect(debbie.locator('#name-dialog')).toBeVisible({ timeout: 15_000 });
  expect(await debbie.evaluate(() => localStorage.length)).toBe(0);

  // Nothing was sent that could have emptied the family's list. Debbie's phone is still listed:
  // the family can remove it.
  await syncNow(mike);
  await expect(mike.locator('#family-phones .phone-name')).toHaveText(['Mike', 'Debbie']);
  await closeFamily(mike);
  await expect(passNames(mike)).toHaveText(['Car']);
  await expect(mike.locator('.pass-card-count strong')).toHaveText(['20']);
  checkMike();
  checkDebbie();
});

test('erasing the phone in one tab cannot make another tab, caught in the middle of a sync, empty the family', async ({ page: mike, context, browser }, testInfo) => {
  const checkMike = await failOnErrorsOrCsp(context);
  await freshApp(mike);
  await addPass(mike, { number: CAR, name: 'Car' });
  await startFamily(mike);
  await closeFamily(mike);
  let checkDebbie = () => {};
  const one = await familyPhone(mike, browser, testInfo, 'Debbie', async (c) => {
    // Requests that never got an answer are cut off when the app restarts.
    checkDebbie = await failOnErrorsOrCsp(c, [/Failed to load resource/]);
  });
  const debbie = one.context();
  const two = await debbie.newPage();
  await two.goto('./');
  await expect(passNames(two)).toHaveText(['Car']);
  await setPin(one);
  await one.reload();
  await expectLocked(one, ['Car', CAR]);

  // Debbie's phone can't leave the family: that request is never answered. And the second tab's
  // sync is caught half-way: its fetch is held back until the phone has been erased.
  const sent: string[] = [];
  const held: Route[] = [];
  await debbie.route(/\/api\/families\/[^/]+\/(devices\/|events)/, async (route) => {
    const request = route.request();
    sent.push(`${request.method()} ${new URL(request.url()).pathname.replace(/^.*\/(devices|events).*$/, '$1')}`);
    if (request.method() === 'DELETE') return;
    if (request.method() === 'GET' && request.frame().page() === two && request.url().includes('/events')) held.push(route);
    else await route.continue();
  });
  await two.click('#family-status');
  await two.click('#family-sync-now');
  await expect.poll(() => held.length).toBeGreaterThan(0);

  await one.click('#lock-forgot-open');
  await one.click('#lock-erase');
  await expect(one.locator('#name-dialog')).toBeVisible({ timeout: 15_000 });
  // The second tab has nothing left either. Its sync now gets its answer and carries on, with the
  // list of passes gone from under it.
  await expect(passNames(two)).toHaveCount(0);
  sent.length = 0;
  for (const route of held) await route.continue();
  await two.waitForTimeout(1500);
  // It sent the family nothing: an empty list would have read as every pass deleted.
  expect(sent.filter((request) => request.startsWith('POST'))).toEqual([]);
  await syncNow(mike);
  await closeFamily(mike);
  await expect(passNames(mike)).toHaveText(['Car']);
  await expect(mike.locator('.pass-card-count strong')).toHaveText(['20']);
  checkMike();
  checkDebbie();
});

test('a link opened while the app is locked is offered after unlocking', async ({ page, context }) => {
  const check = await failOnErrorsOrCsp(context);
  await freshApp(page);
  await addPass(page, { number: CAR, name: NAME });
  await page.click('#back');
  // A phone-to-phone link to this phone's own pass, for later.
  await page.click('#sync-open');
  const syncLink = await shownSyncLink(page);
  await page.click('#sync-dialog button:has-text("Done")');
  await setPin(page);
  // (A made-up invitation: opening one asks the server nothing.)
  const payload = `${'k'.repeat(43)}.${'c'.repeat(22)}`;

  // The app is opened with an invitation link. It is locked; the link's text is out of the address
  // at once, and nothing is asked yet.
  await page.goto('about:blank');
  await page.goto(`./#join=${payload}`);
  await expectLocked(page);
  await expect(page).toHaveURL(/\/app\/$/);
  await expect(page.locator('#join-confirm')).toBeHidden();
  expect(await page.content()).not.toContain(payload);
  // Once unlocked, the invitation is offered.
  await unlock(page);
  await expect(page.locator('#join-confirm')).toBeVisible();
  await expect(page.locator('#join-confirm')).toContainText('Join this family?');
  await page.click('#join-no');
  await expect(passNames(page)).toHaveText([NAME]);

  // The same for a link opened in an app that is already open and locked.
  await page.reload();
  await expectLocked(page);
  await page.goto(`./#recover=${payload}`);
  await expect(page).toHaveURL(/\/app\/$/);
  await expectLocked(page);
  await unlock(page);
  await expect(page.locator('#join-confirm')).toBeVisible();
  await page.click('#join-no');

  // And for a phone-to-phone sync link.
  await page.goto('about:blank');
  await page.goto(syncLink);
  await expectLocked(page);
  await expect(page).toHaveURL(/\/app\/#\/$/);
  await unlock(page);
  await expect(page.locator('#toast')).toContainText('Already up to date');

  // A phone that hasn't been asked its name is asked after unlocking, and then offered the link.
  await page.evaluate(() => localStorage.setItem('wsf.settings.v1', '{}'));
  await page.goto('about:blank');
  await page.goto(`./#join=${payload}`);
  await expectLocked(page);
  await expect(page.locator('#name-dialog')).toBeHidden();
  await unlock(page);
  await expect(page.locator('#name-dialog')).toBeVisible();
  await expect(page.locator('#join-confirm')).toBeHidden();
  await page.fill('#name-input', 'Mike');
  await page.keyboard.press('Enter');
  await expect(page.locator('#join-confirm')).toBeVisible();
  await page.click('#join-no');
  check();
});

test('a PIN set, turned off or forgotten in one tab takes effect in the other', async ({ page: one, context }) => {
  const check = await failOnErrorsOrCsp(context);
  await one.clock.install();
  await freshApp(one);
  await addPass(one, { number: CAR, name: NAME });
  await one.click('#back');
  const two = await context.newPage();
  await two.goto('./');
  await expect(passNames(two)).toHaveText([NAME]);

  // Set in one tab: the other stays open for now, and its Settings knows about the PIN.
  await setPin(one);
  await expect(lockScreen(two)).toBeHidden();
  await two.click('#settings-open');
  await expect(two.locator('#pin-change')).toBeVisible();
  await expect(two.locator('#pin-set')).toBeHidden();
  await two.click('#settings-dialog button:has-text("Done")');
  // It locks when it comes back after more than a minute out of view.
  await setVisible(two, false);
  await two.clock.fastForward(61_000);
  await setVisible(two, true);
  await expectLocked(two);

  // Turned off in the first tab: the second doesn't stay locked.
  await one.click('#settings-open');
  await one.click('#pin-off');
  await one.fill('#pin-current', PIN);
  await one.click('#pin-save');
  await expect(one.locator('#toast')).toContainText('PIN lock is off.');
  await one.click('#settings-dialog button:has-text("Done")');
  await expect(lockScreen(two)).toBeHidden();
  await expect(passNames(two)).toHaveText([NAME]);

  // Set again, then changed in the first tab while the second is locked: the second takes the new PIN.
  await setPin(one);
  await two.reload();
  await expectLocked(two);
  await one.click('#settings-open');
  await one.click('#pin-change');
  await one.fill('#pin-current', PIN);
  await one.fill('#pin-new', '975310');
  await one.fill('#pin-again', '975310');
  await one.click('#pin-save');
  await expect(one.locator('#toast')).toContainText('PIN changed.');
  await one.click('#settings-dialog button:has-text("Done")');
  await tryPin(two, PIN);
  await expect(lockMessage(two)).toHaveText('Wrong PIN. Try again.');
  await unlock(two, '975310');
  await expect(passNames(two)).toHaveText([NAME]);

  // Forgotten and erased in the second tab: the first has nothing left to show either.
  await two.reload();
  await expectLocked(two);
  await two.click('#lock-forgot-open');
  await two.click('#lock-erase');
  await expect(two.locator('#name-dialog')).toBeVisible();
  await expect(passNames(one)).toHaveCount(0);
  await expect(one.locator('#empty')).toBeVisible();
  await expect(lockScreen(one)).toBeHidden();
  expect(await storedPasses(one)).toHaveLength(0);
  check();
});

test('with a PIN set nothing is drawn even before the app has loaded, and a damaged record is no PIN', async ({ page, context }) => {
  // The browser logs the script that is kept from loading below.
  const check = await failOnErrorsOrCsp(context, [/Failed to load resource/]);
  await freshApp(page);
  await addPass(page, { number: CAR, name: NAME });
  await setPin(page);

  // The app's own script never arrives: the page stays undrawn all the same.
  await context.route(/\/app\/assets\/[^/]+\.js$/, (route) => route.abort());
  await page.reload();
  await expect(page.locator('html')).toHaveClass('locked');
  for (const part of ['.app-header', 'main', '.app-footer', '#lock-dialog']) await expect(page.locator(part), part).toBeHidden();
  expect((await page.evaluate(() => document.body.innerText)).trim()).toBe('');
  await context.unroute(/\/app\/assets\/[^/]+\.js$/);
  await page.reload();
  await expectLocked(page);

  // A stored record that can't be read is no PIN at all: the app opens, and offers to set one.
  await page.evaluate(() => localStorage.setItem('family.lock.v1', '{"salt":"gone"'));
  await page.reload();
  await expect(page.locator('#pass-name')).toHaveText(NAME);
  await expect(page.locator('html')).not.toHaveClass(/locked/);
  await expect(lockScreen(page)).toBeHidden();
  await page.click('#settings-open');
  await expect(page.locator('#pin-set')).toBeVisible();
  check();
});
