// The PIN lock's screens: the lock screen that covers the app, the way out for a forgotten PIN, and
// the “PIN lock” part of Settings. The rules (what a PIN is, its hash, the waits) are in lock.ts,
// which also says what the lock does and doesn't protect against.
//
// How the app is covered. While it is locked, <html> has the class `locked`, and the style sheet
// then draws nothing but the lock screen: not the page, not a dialog that was open, not the toast.
// (When the app is opened, public/lock-boot.js sets the class even before this script has loaded.)
// The lock screen is a modal dialog on top of everything, so whatever is behind it can't be tapped,
// focused or read out either. Dialogs that were open stay open underneath, with what was typed in
// them, and are there again after unlocking. Two things follow from the lock screen being an open
// dialog, and the rest of the app relies on them: `dialogOpen()` is true while the app is locked, so
// whatever waits for “no dialog open” (a link the app was opened with, asking for a name) waits for
// the PIN too; and the toast is never put inside the lock screen (see `topModal` in dom.ts).

import { $, openModal, toast } from './dom';
import { eraseLocalData } from './erase';
import type { FamilyEngine } from './family/engine';
import { afterRight, afterWrong, clearLock, loadLock, makeLock, pinProblem, saveLock, settle, shouldRelock, verifyPin, waitLeft, waitText, type LockRecord } from './lock';

export interface LockUiDeps {
  /** The family engine in use, to take this phone out of the family when it is erased. */
  engine: () => FamilyEngine;
  /** Draw the app for the lock's new state: nothing while locked, everything again once unlocked. */
  render: () => void;
  /** Make the family engine go quiet for good: once the phone is erased, nothing it was in the middle of may be saved. */
  silence: () => void;
  /** Where the app starts: its address without any `#…`. */
  appUrl: () => string;
}

export interface LockUi {
  /** Whether the app is locked right now. */
  locked(): boolean;
  /** Another tab changed what is stored: the PIN may have been set, changed or turned off there. */
  adoptStorage(): void;
}

/** How long leaving the family may take when the phone is erased. Not leaving is fine: the family can remove the phone. */
const LEAVE_MS = 5000;

const HINT_OFF =
  'Asks for a PIN each time Family Passes is opened, to keep other people who use this phone out of your passes. The PIN is only for this phone: it isn’t shared with your family.';
const HINT_ON = 'PIN lock is on. Family Passes asks for your PIN each time it is opened, and when you come back to it after more than a minute.';

const waitMessage = (left: number): string => `Too many wrong tries. Try again in ${waitText(left)}.`;

/** Shown as unavailable, but still focusable: a disabled button would drop the keyboard focus. */
function setBusy(button: HTMLElement, busy: boolean): void {
  if (busy) button.setAttribute('aria-disabled', 'true');
  else button.removeAttribute('aria-disabled');
}

/**
 * The stored record as it stands now, or null when no PIN is set. Read from storage every time,
 * never remembered: another tab may have set, changed or removed the PIN, or counted a wrong try.
 */
function current(): LockRecord | null {
  const stored = loadLock();
  if (!stored) return null;
  const record = settle(stored, Date.now());
  if (record !== stored) saveLock(record);
  return record;
}

type Attempt = 'right' | 'wrong' | 'wait' | 'off';

/**
 * Check a PIN against the stored one, and count the try. `wait`: no try is accepted yet, and this
 * one wasn't looked at. `off`: there is no PIN any more. Tries made in Settings (to change the PIN
 * or turn the lock off) are counted like those on the lock screen.
 */
async function attempt(pin: string): Promise<Attempt> {
  const record = current();
  if (!record) return 'off';
  if (waitLeft(record, Date.now()) > 0) return 'wait';
  const right = await verifyPin(record, pin);
  // Counted on the record as it is by now: another tab may have counted a try of its own meanwhile.
  const latest = loadLock();
  if (latest && latest.hash === record.hash) saveLock(right ? afterRight(latest) : afterWrong(latest, Date.now()));
  return right ? 'right' : 'wrong';
}

export function initLockUi(deps: LockUiDeps): LockUi {
  const root = document.documentElement;
  const dialog = $<HTMLDialogElement>('lock-dialog');
  const form = $<HTMLFormElement>('lock-form');
  const pin = $<HTMLInputElement>('lock-pin');
  const message = $('lock-message');
  const live = $('lock-live');
  const unlockButton = $('lock-unlock');
  const forgot = $('lock-forgot');

  // What is typed must not be readable over a shoulder. The fields are text made unreadable by the
  // style sheet rather than password fields, so that no password manager offers to save the PIN (it
  // would then leave the phone) or to fill it in (for whoever holds the phone). Where the style
  // isn't supported, a password field it is: hiding the PIN matters more.
  if (!CSS.supports('-webkit-text-security', 'disc')) {
    for (const input of document.querySelectorAll<HTMLInputElement>('.pin-input')) input.type = 'password';
  }

  // ---------- locking and unlocking ----------

  let locked = false;
  /** A PIN is being checked. */
  let checking = false;
  /** The lock screen is counting down a wait. */
  let waiting = false;
  let tick = 0;
  /** When the app went out of view, if it is. */
  let hiddenAt: number | null = null;
  let sayTimer = 0;

  /** Read `text` out, once. (A status region is read when its text changes after it is in the page, hence the short wait.) */
  function say(text: string): void {
    clearTimeout(sayTimer);
    live.textContent = '';
    sayTimer = window.setTimeout(() => (live.textContent = text), 50);
  }

  function setMessage(text: string, invalid = false): void {
    message.textContent = text;
    if (invalid) pin.setAttribute('aria-invalid', 'true');
    else pin.removeAttribute('aria-invalid');
  }

  /** Put the lock screen on top of every other dialog, where all that is behind it is out of reach. */
  function raise(): void {
    const focused = dialog.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    // Closed and opened again in one go: the dialog opened last is the one on top. (Not `openModal`:
    // that puts away the toast, and one that is waiting for an answer should still be there afterwards.)
    if (dialog.open) dialog.close();
    dialog.showModal();
    focused?.focus();
  }

  // A dialog that something opens while the app is locked (an answer from the server arriving, say)
  // would sit on top of the lock screen and make it unreachable. It stays hidden like the rest, and
  // the lock screen goes back on top. Dialogs don't announce being opened, so the attribute is watched.
  const watch = new MutationObserver((changes) => {
    if (locked && changes.some((c) => c.target !== dialog && c.target instanceof HTMLDialogElement && c.target.open)) raise();
  });

  function showForgot(show: boolean): void {
    form.hidden = show;
    forgot.hidden = !show;
    dialog.classList.toggle('asking', show);
    // The safe choice gets the focus, as in the app's other “are you sure” questions.
    if (show) $('lock-forgot-back').focus();
    else pin.focus();
  }

  /** The lock screen's wait, if there is one: said under the field, counting down. */
  function refresh(): void {
    const record = current();
    const left = record ? waitLeft(record, Date.now()) : 0;
    if (left > 0) {
      waiting = true;
      setMessage(waitMessage(left));
      if (!tick) tick = window.setInterval(refresh, 1000);
    } else {
      clearInterval(tick);
      tick = 0;
      if (waiting) {
        waiting = false;
        setMessage('');
        say('You can try again now.');
      }
    }
    setBusy(unlockButton, checking || left > 0);
  }

  /** Lock the app. `draw` is false only when the app is starting, before there is anything drawn to put away. */
  function lock(draw = true): void {
    if (locked) return;
    locked = true;
    root.classList.add('locked');
    // The camera isn't left running behind the lock, nor a half-typed PIN sitting in Settings.
    for (const id of ['scan-dialog', 'pin-dialog']) {
      const open = $<HTMLDialogElement>(id);
      if (open.open) open.close();
    }
    pin.value = '';
    setMessage('');
    showForgot(false);
    raise();
    watch.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
    refresh();
    if (draw) deps.render();
  }

  function unlock(): void {
    if (!locked) return;
    locked = false;
    watch.disconnect();
    clearInterval(tick);
    tick = 0;
    waiting = false;
    pin.value = '';
    setMessage('');
    clearTimeout(sayTimer);
    live.textContent = '';
    // Drawn afresh before it is uncovered: the passes may have changed while the app was locked.
    deps.render();
    root.classList.remove('locked');
    if (dialog.open) dialog.close();
  }

  // Esc and the back gesture ask the dialog to close; a second Esc closes it whatever the answer,
  // as does anything that closes every dialog. Still locked, it comes straight back. In between the
  // page stays undrawn, because that goes by the `locked` class and not by this dialog.
  dialog.addEventListener('cancel', (e) => e.preventDefault());
  dialog.addEventListener('close', () => {
    if (locked && !dialog.open) raise();
  });

  // Pasting a picture anywhere in the page starts adding a pass (main.ts). Not from behind the lock.
  document.addEventListener(
    'paste',
    (e) => {
      if (locked) e.stopPropagation();
    },
    true,
  );

  async function tryUnlock(): Promise<void> {
    if (checking) return;
    const value = pin.value;
    const record = current();
    if (!record) {
      unlock(); // the lock was turned off in another tab
      return;
    }
    if (waitLeft(record, Date.now()) > 0) {
      pin.value = '';
      refresh();
      say(message.textContent ?? '');
      return;
    }
    // Not a PIN at all: it can't be the right one, so it isn't counted as a try.
    const problem = !value ? 'Enter your PIN.' : pinProblem(value) ? 'A PIN is 4 to 12 digits.' : '';
    if (problem) {
      setMessage(problem, true);
      say(problem);
      pin.focus();
      return;
    }
    checking = true;
    setBusy(unlockButton, true);
    let result: Attempt | 'failed';
    try {
      result = await attempt(value);
    } catch {
      result = 'failed'; // the browser couldn't do the sum
    } finally {
      checking = false;
    }
    if (result === 'right' || result === 'off') {
      unlock();
      return;
    }
    if (!locked) return; // unlocked meanwhile, from another tab
    pin.value = '';
    refresh();
    if (result === 'failed') setMessage('Something went wrong. Try again.', true);
    else if (!waiting) setMessage('Wrong PIN. Try again.', true);
    say(result === 'wrong' && waiting ? `Wrong PIN. ${message.textContent}` : (message.textContent ?? ''));
    pin.focus();
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    void tryUnlock();
  });
  pin.addEventListener('input', () => {
    if (!waiting) setMessage('');
  });

  // ---------- out of view ----------

  const away = (): void => {
    if (hiddenAt === null) hiddenAt = Date.now();
  };
  const back = (): void => {
    const since = hiddenAt;
    hiddenAt = null;
    if (locked) refresh();
    else if (shouldRelock(since, Date.now()) && current()) lock();
  };
  document.addEventListener('visibilitychange', () => (document.visibilityState === 'hidden' ? away() : back()));
  // A page kept in the back/forward cache: it may hear of nothing else on its way out or back.
  window.addEventListener('pagehide', away);
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) back();
  });

  // ---------- a forgotten PIN ----------

  const eraseButton = $('lock-erase');
  const backButton = $('lock-forgot-back');
  const eraseStatus = $('lock-erase-status');
  let erasing = false;

  function setEraseStatus(text: string, state = ''): void {
    eraseStatus.hidden = !text;
    eraseStatus.textContent = text;
    eraseStatus.className = `import-status ${state}`.trim();
  }

  /**
   * Erase this phone's copy of everything and start the app again. The order matters. First the
   * phone leaves the family, if it can within a few seconds. Then the family engine is silenced,
   * so a sync that was under way can't save the passes back, and so nothing is ever sent after the
   * passes are gone: an empty list reaching the family would delete the family's passes. Only then
   * is the storage cleared. `engine.localChanged()` is never called here.
   */
  async function erase(): Promise<void> {
    if (erasing) return;
    erasing = true;
    setBusy(eraseButton, true);
    setBusy(backButton, true);
    setEraseStatus('Erasing…');
    const engine = deps.engine();
    if (engine.status().state === 'active' && navigator.onLine) {
      const leaving = engine.leave().catch(() => undefined);
      await Promise.race([leaving, new Promise((resolve) => setTimeout(resolve, LEAVE_MS))]);
    }
    deps.silence();
    try {
      await eraseLocalData();
    } catch {
      erasing = false;
      setBusy(eraseButton, false);
      setBusy(backButton, false);
      setEraseStatus('Couldn’t erase: this browser’s storage is blocked.', 'warn');
      return;
    }
    // Back to the app's start page, loaded afresh: nothing of the old state is left in memory.
    history.replaceState(null, '', deps.appUrl());
    location.reload();
  }

  $('lock-forgot-open').addEventListener('click', () => {
    setEraseStatus('');
    showForgot(true);
  });
  backButton.addEventListener('click', () => {
    if (!erasing) showForgot(false);
  });
  eraseButton.addEventListener('click', () => void erase());

  // ---------- Settings ----------

  type Mode = 'set' | 'change' | 'off';
  const TEXT: Record<Mode, { title: string; lead: string; save: string }> = {
    set: { title: 'Set a PIN', lead: 'Family Passes will ask for this PIN each time it is opened. It stays on this phone.', save: 'Set PIN' },
    change: { title: 'Change PIN', lead: 'Enter the PIN you use now, then the new one.', save: 'Change PIN' },
    off: { title: 'Turn off PIN lock', lead: 'Enter your PIN to turn the lock off. Family Passes will then open without asking.', save: 'Turn off' },
  };
  const pinDialog = $<HTMLDialogElement>('pin-dialog');
  const pinCurrent = $<HTMLInputElement>('pin-current');
  const pinNew = $<HTMLInputElement>('pin-new');
  const pinAgain = $<HTMLInputElement>('pin-again');
  const pinFields = [pinCurrent, pinNew, pinAgain];
  const pinSave = $('pin-save');
  let mode: Mode = 'set';
  let saving = false;

  function renderSettings(): void {
    const on = current() !== null;
    $('pin-hint').textContent = on ? HINT_ON : HINT_OFF;
    $('pin-set').hidden = on;
    $('pin-change').hidden = $('pin-off').hidden = !on;
  }

  function fieldError(input: HTMLInputElement, text: string): void {
    $(`${input.id}-error`).textContent = text;
    if (!text) {
      input.removeAttribute('aria-invalid');
      return;
    }
    input.setAttribute('aria-invalid', 'true');
    input.focus();
  }

  function openPin(next: Mode): void {
    mode = next;
    $('pin-title').textContent = TEXT[mode].title;
    $('pin-lead').textContent = TEXT[mode].lead;
    pinSave.textContent = TEXT[mode].save;
    $('pin-current-field').hidden = mode === 'set';
    $('pin-new-field').hidden = $('pin-again-field').hidden = $('pin-warning').hidden = mode === 'off';
    // The numeric keypad's own key: on to the next field, or done.
    pinCurrent.enterKeyHint = mode === 'off' ? 'done' : 'next';
    for (const input of pinFields) {
      input.value = '';
      fieldError(input, '');
    }
    openModal(pinDialog);
    (mode === 'set' ? pinNew : pinCurrent).focus();
  }

  /** The Settings form was sent: check what was typed, then set, change or remove the PIN. */
  async function savePin(): Promise<void> {
    if (saving) return;
    for (const input of pinFields) fieldError(input, '');
    // The new PIN is looked at before the current one is checked, so a slip in it doesn't cost a try.
    if (mode !== 'set' && !pinCurrent.value) return fieldError(pinCurrent, 'Enter your current PIN.');
    if (mode !== 'off') {
      const problem = pinProblem(pinNew.value);
      if (problem) return fieldError(pinNew, problem);
      if (pinAgain.value !== pinNew.value) return fieldError(pinAgain, 'The two PINs don’t match. Type the same PIN again.');
    }
    saving = true;
    setBusy(pinSave, true);
    try {
      // The PIN may have been set or turned off in another tab since this form was opened.
      const exists = current() !== null;
      if (exists !== (mode !== 'set')) {
        pinDialog.close();
        toast(exists ? 'PIN lock is already on.' : 'PIN lock is already off.');
        return;
      }
      if (mode !== 'set') {
        const result = await attempt(pinCurrent.value);
        if (result === 'wait' || result === 'wrong') {
          const record = current();
          const left = record ? waitLeft(record, Date.now()) : 0;
          pinCurrent.value = '';
          fieldError(pinCurrent, result === 'wait' ? waitMessage(left) : left > 0 ? `Wrong PIN. ${waitMessage(left)}` : 'Wrong PIN. Try again.');
          return;
        }
      }
      if (mode === 'off') {
        clearLock();
      } else if (!saveLock(await makeLock(pinNew.value))) {
        fieldError(pinNew, 'Couldn’t save: this browser’s storage is full or blocked.');
        return;
      }
      pinDialog.close();
      toast(mode === 'set' ? 'PIN lock is on.' : mode === 'change' ? 'PIN changed.' : 'PIN lock is off.');
    } catch {
      fieldError(mode === 'set' ? pinNew : pinCurrent, 'Something went wrong. Try again.');
    } finally {
      saving = false;
      setBusy(pinSave, false);
      renderSettings();
    }
  }

  $('pin-set').addEventListener('click', () => openPin('set'));
  $('pin-change').addEventListener('click', () => openPin('change'));
  $('pin-off').addEventListener('click', () => openPin('off'));
  $('pin-cancel').addEventListener('click', () => {
    if (!saving) pinDialog.close();
  });
  for (const input of pinFields) input.addEventListener('input', () => fieldError(input, ''));
  $('pin-form').addEventListener('submit', (e) => {
    e.preventDefault();
    void savePin();
  });
  pinDialog.addEventListener('close', () => {
    // A PIN isn't left sitting in the page.
    for (const input of pinFields) input.value = '';
  });
  $('settings-open').addEventListener('click', renderSettings);

  // ---------- start ----------

  renderSettings();
  // With a PIN set, the app starts locked: this runs before anything is drawn, asked or offered.
  // (public/lock-boot.js has already kept the page undrawn while this script was loading. If what
  // it found stored turns out not to be a usable record, there is no PIN, and the page is drawn.)
  if (current()) lock(false);
  else root.classList.remove('locked');

  return {
    locked: () => locked,
    adoptStorage() {
      if (locked && !current()) unlock(); // turned off in another tab, or the phone was erased there
      else if (locked) refresh();
      renderSettings();
    },
  };
}
