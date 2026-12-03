import { expect, test } from '@playwright/test';
import QRCode from 'qrcode';
import { addPass, CAR, dayFromNow, fakeCamera, failOnPageErrors, freshApp, otherPhone, remaining, scanShownCode, shownSyncLink, storedPasses, WALK } from './helpers';

test.describe('your name', () => {
  test('a new phone asks who is using it, and records that name with each ride', async ({ page }) => {
    await freshApp(page, null);
    await expect(page.locator('#name-dialog')).toBeVisible();
    await page.fill('#name-input', '   ');
    await page.click('#name-dialog button[value="save"]');
    await expect(page.locator('#name-dialog')).toBeVisible(); // a blank name isn't one

    await page.fill('#name-input', ' Debbie ');
    await page.click('#name-dialog button[value="save"]');
    await expect(page.locator('#name-dialog')).toBeHidden();

    await addPass(page, { number: CAR });
    await page.click('#use');
    await expect(page.locator('#log li')).toContainText('Debbie used 1 ride');
    await expect(page.locator('#log li time')).toHaveText(/\w{3} \d{1,2}, \d{1,2}:\d{2}/);

    // Asked once: not again after a reload.
    await page.reload();
    await expect(page.locator('#name-dialog')).toBeHidden();
  });

  test('the question can’t be skipped; if a browser lets it close anyway, it comes back before anything is recorded', async ({ page }) => {
    await freshApp(page, null);
    await page.keyboard.press('Escape');
    await expect(page.locator('#name-dialog')).toBeVisible();
    // Browsers without closedby="none" close a dialog on Escape. Stand in for that.
    await page.locator('#name-dialog').evaluate((d: HTMLDialogElement) => d.close());

    await page.click('#add-open');
    await page.fill('#f-number', CAR);
    await page.click('#pass-save');
    await expect(page.locator('#name-dialog')).toBeVisible();
    await page.fill('#name-input', 'Mike');
    await page.keyboard.press('Enter');
    // Saving carries on by itself once the name is known.
    await expect(page.locator('#view-pass')).toBeVisible();
    await page.click('#use');
    await expect(page.locator('#log li')).toContainText('Mike used 1 ride');
  });

  test('the name can be changed in Settings; earlier rides keep the name they were recorded with', async ({ page }) => {
    await freshApp(page);
    await addPass(page, { number: CAR });
    await page.click('#use');
    await page.click('#settings-open');
    await expect(page.locator('#user-name')).toHaveValue('Mike');
    await page.fill('#user-name', 'Michael');
    await page.click('#settings-dialog button:has-text("Done")');
    await page.click('#use');
    await expect(page.locator('#log li .who')).toHaveText(['Michael', 'Mike']);

    await page.click('#settings-open');
    await page.fill('#user-name', '');
    await page.click('#settings-dialog button:has-text("Done")');
    await page.click('#settings-open');
    await expect(page.locator('#user-name')).toHaveValue('Michael'); // can't be blanked
  });
});

test.describe('two phones', () => {
  test('a link gives the other phone the pass and its history, and rides recorded on both are combined', async ({ page: mike, browser }, testInfo) => {
    const check = failOnPageErrors(mike);
    await freshApp(mike);
    await addPass(mike, { number: CAR, name: 'Car' });
    await mike.click('#use');
    await mike.click('#back');
    await mike.click('#sync-open');
    await expect(mike.locator('#sync-what')).toContainText('“Car”');
    const link = await shownSyncLink(mike);
    expect(link).toContain('/wsf-pass-manager/#sync=1.1.1~Mike~');
    await mike.click('#sync-dialog button:has-text("Done")');

    // Debbie opens the link Mike sent.
    const debbie = await otherPhone(browser, testInfo, 'Debbie');
    await debbie.goto(link);
    await expect(debbie.locator('#receive-title')).toHaveText('Add passes from Mike?');
    await expect(debbie.locator('#receive-list li')).toHaveText('Car19 rides left · new on this phone');
    await debbie.click('#receive-dialog button[value="accept"]');
    await expect(debbie.locator('#toast')).toContainText('Added “Car” from Mike.');
    expect(debbie.url()).not.toContain('sync='); // the pass number doesn't linger in the address bar

    await debbie.locator('.pass-card', { hasText: 'Car' }).click();
    await expect(remaining(debbie)).toHaveText('19 rides');
    expect(await scanShownCode(debbie)).toBe(CAR);
    await expect(debbie.locator('#log li')).toContainText('Mike used 1 ride');

    // Each uses a ride without the other knowing.
    await debbie.click('#use');
    await expect(remaining(debbie)).toHaveText('18 rides');
    await mike.locator('.pass-card').click();
    await mike.click('#use');
    await expect(remaining(mike)).toHaveText('18 rides');

    // Mike reads Debbie's code: her ride is added to his.
    await debbie.click('#back');
    await debbie.click('#sync-open');
    const back = await shownSyncLink(debbie);
    await debbie.click('#sync-dialog button:has-text("Done")');
    await mike.goto(back);
    await expect(mike.locator('#receive-title')).toHaveText('Update passes from Debbie?');
    await expect(mike.locator('#receive-list li')).toContainText('17 rides left · this phone has 18');
    await mike.click('#receive-dialog button[value="accept"]');
    await expect(mike.locator('#toast')).toContainText('Updated “Car” from Debbie.');
    await mike.locator('.pass-card').click();
    await expect(remaining(mike)).toHaveText('17 rides');
    await expect(mike.locator('#log li .who')).toHaveCount(3);
    await expect(mike.locator('#log li', { hasText: 'Debbie used 1 ride' })).toHaveCount(1);

    // The same link again has nothing new.
    await mike.goto(back);
    await expect(mike.locator('#toast')).toContainText('Already up to date with Debbie’s phone.');
    await expect(mike.locator('#receive-dialog')).toBeHidden();

    // And Debbie reads Mike's: both now agree, with the same three rides.
    await mike.click('#sync-open');
    await debbie.goto(await shownSyncLink(mike));
    await debbie.click('#receive-dialog button[value="accept"]');
    await debbie.locator('.pass-card').click();
    await expect(remaining(debbie)).toHaveText('17 rides');
    const events = async (p: typeof mike) => ((await storedPasses(p))[0] as { events: unknown[] }).events;
    expect(await events(debbie)).toEqual(await events(mike));
    check();
  });

  test('scanning the other phone’s code with the camera pulls its passes in', async ({ page: mike, browser }, testInfo) => {
    await freshApp(mike);
    await addPass(mike, { number: CAR, name: 'Car' });
    await mike.click('#use');
    await addPass(mike, { number: WALK, kind: 'passenger', name: 'Walk-ons' });
    await mike.click('#back');
    await mike.click('#sync-open');
    await expect(mike.locator('#sync-pager')).toBeHidden(); // two passes fit one code
    const link = await shownSyncLink(mike);

    const debbie = await otherPhone(browser, testInfo, 'Debbie', (context) => fakeCamera(context, link));
    const check = failOnPageErrors(debbie);
    await debbie.click('#sync-open');
    await expect(debbie.locator('#sync-none')).toBeVisible(); // nothing of her own to show yet
    await debbie.click('#sync-scan');
    await expect(debbie.locator('#toast')).toContainText('Added “Car” and “Walk-ons” from Mike.', { timeout: 15_000 });
    await expect(debbie.locator('#scan-dialog')).toBeHidden();
    await expect(debbie.locator('#sync-dialog')).toBeHidden();
    await expect(debbie.locator('.pass-card-name')).toHaveText(['Car', 'Walk-ons']);
    await expect(debbie.locator('.pass-card-count strong')).toHaveText(['19', '10']);
    // The camera is released.
    expect(await debbie.locator('#scan-video').evaluate((v: HTMLVideoElement) => v.srcObject)).toBeNull();
    check();
  });

  test('pointing the scanner at a pass itself starts adding that pass', async ({ page, context }) => {
    await fakeCamera(context, CAR);
    await freshApp(page);
    await page.click('#sync-open');
    await page.click('#sync-scan');
    await expect(page.locator('#pass-dialog')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#f-number')).toHaveValue(CAR);
    await expect(page.locator('#scan-dialog')).toBeHidden();
  });

  test('a code that isn’t from the app is refused, and the scanner keeps looking', async ({ page, context }) => {
    await fakeCamera(context, 'https://example.com/');
    await freshApp(page);
    await page.click('#sync-open');
    await page.click('#sync-scan');
    await expect(page.locator('#scan-status')).toContainText('isn’t a Ferry Passes sync code', { timeout: 15_000 });
    await page.click('#scan-close');
    await expect(page.locator('#sync-dialog')).toBeVisible();
  });

  test('a picture of a sync code can be read from the add form', async ({ page: mike, browser }, testInfo) => {
    await freshApp(mike);
    await addPass(mike, { number: CAR, name: 'Car' });
    await mike.click('#back');
    await mike.click('#sync-open');
    const shot = testInfo.outputPath('code.png');
    await QRCode.toFile(shot, await shownSyncLink(mike), { width: 600, margin: 4 });

    const debbie = await otherPhone(browser, testInfo, 'Debbie');
    await debbie.click('#add-open');
    await debbie.setInputFiles('#image-file', shot);
    await expect(debbie.locator('#receive-title')).toHaveText('Add passes from Mike?', { timeout: 20_000 });
    await expect(debbie.locator('#pass-dialog')).toBeHidden();
    await debbie.click('#receive-dialog button[value="accept"]');
    await expect(debbie.locator('.pass-card-name')).toHaveText(['Car']);
  });

  test('“Send as a link” copies a link with every current pass', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await freshApp(page);
    await addPass(page, { number: CAR, name: 'Car' });
    await addPass(page, { number: WALK, kind: 'passenger', name: 'Expired', expires: await dayFromNow(page, -3) });
    await page.click('#back');
    await page.click('#sync-open');
    await expect(page.locator('#sync-what')).toContainText('“Car”');
    await expect(page.locator('#sync-what')).not.toContainText('Expired'); // expired passes aren't sent
    await page.click('#sync-link');
    await expect(page.locator('#sync-status')).toContainText('Link copied');
    const link = await page.evaluate(() => navigator.clipboard.readText());
    expect(link).toMatch(/\/wsf-pass-manager\/#sync=1\.1\.1~Mike~/);
    expect(link).toContain(CAR);
    expect(link).not.toContain(WALK);
  });

  test('a new phone opening a link is asked its name first, then offered the passes', async ({ page: mike, browser }, testInfo) => {
    await freshApp(mike);
    await addPass(mike, { number: CAR, name: 'Car' });
    await mike.click('#back');
    await mike.click('#sync-open');
    const link = await shownSyncLink(mike);

    const debbie = await otherPhone(browser, testInfo, null);
    await debbie.goto('about:blank');
    await debbie.goto(link); // first ever visit, straight from the link
    await expect(debbie.locator('#name-dialog')).toBeVisible();
    await expect(debbie.locator('#receive-dialog')).toBeHidden();
    await debbie.fill('#name-input', 'Debbie');
    await debbie.keyboard.press('Enter');
    await expect(debbie.locator('#receive-title')).toHaveText('Add passes from Mike?');
    await debbie.click('#receive-dialog button[value="accept"]');
    await debbie.locator('.pass-card').click();
    await debbie.click('#use');
    await expect(debbie.locator('#log li')).toContainText('Debbie used 1 ride');
  });

  test('a damaged link is refused with a message', async ({ page }) => {
    await freshApp(page);
    await page.goto('./#sync=1.1.1~Mike~garbage');
    await expect(page.locator('#toast')).toContainText('damaged or isn’t a Ferry Passes code');
    expect(await storedPasses(page)).toHaveLength(0);
  });

  test('a long history is split over several codes, each readable', async ({ page, browser }, testInfo) => {
    await freshApp(page);
    // Three well-used passes, stored directly: more history than one code holds.
    await page.evaluate(() => {
      const t0 = Date.UTC(2026, 10, 1);
      const pass = (i: number) => ({
        id: `p${i}`,
        kind: i ? 'passenger' : 'vehicle',
        name: `Pass ${i + 1}`,
        number: String(1000000000000000000000n + BigInt(i)),
        total: 200,
        expires: null,
        order: '',
        events: Array.from({ length: 60 }, (_, k) => ({ at: t0 + (k * 7 + i) * 3_600_000, by: k % 2 ? 'Mike' : 'Debbie', type: 'use', n: 1 })),
        createdAt: t0 + i,
        editedAt: t0,
      });
      localStorage.setItem('wsf.passes.v1', JSON.stringify([pass(0), pass(1), pass(2)]));
    });
    await page.reload();
    await page.click('#sync-open');
    await expect(page.locator('#sync-pager')).toBeVisible();
    const label = await page.locator('#sync-page').textContent();
    const count = Number(/of (\d+)/.exec(label!)![1]);
    expect(count).toBeGreaterThan(1);

    const debbie = await otherPhone(browser, testInfo, 'Debbie');
    for (let i = 1; i <= count; i++) {
      await expect(page.locator('#sync-page')).toHaveText(`Code ${i} of ${count}`);
      await debbie.goto(await shownSyncLink(page));
      await debbie.click('#receive-dialog button[value="accept"]');
      await expect(debbie.locator('#receive-dialog')).toBeHidden();
      if (i < count) await page.click('#sync-next');
    }
    await expect(debbie.locator('.pass-card-name')).toHaveText(['Pass 1', 'Pass 2', 'Pass 3']);
    await expect(debbie.locator('.pass-card-count strong')).toHaveText(['140', '140', '140']);
  });
});
