// The family screens: the status line above the passes, the Family page, and the dialogs it
// opens to invite a phone, join a family and show a recovery code. The engine (src/family) does
// the work; this draws its state and passes the person's choices on.

import { $, announce, copyText, h, openModal, toast } from './dom';
import { FamilyError, parseFamilyLink, type FamilyDevice, type FamilyEngine } from './family/engine';
import {
  isIosBrowserTab,
  joinFailure,
  needsAttention,
  phoneJoined,
  phoneName,
  phoneSeen,
  removeQuestion,
  sentence,
  statusDetail,
  statusSummary,
  type JoinKind,
  type StatusView,
} from './familytext';
import { formatDay, megabytes, timeLeft } from './format';
import { qrSvg } from './qr';
import { extractPayload } from './sync';

export interface FamilyUiDeps {
  /** The engine in use. It is replaced when another tab changes the family's stored state. */
  engine: () => FamilyEngine;
  /** The app's address, without any `#…`. */
  appUrl: () => string;
  /** Run an action that needs the person's name, asking for it first if need be. */
  withUser: (action: () => void) => void;
  /** Run an action once no dialog is open. */
  whenClear: (action: () => void) => void;
  /** Open the camera scanner. What it reads comes back through `offer`. */
  scan: () => void;
  /** A phone-to-phone sync code was pasted where an invitation was expected. */
  receiveSync: (payload: string) => void;
  /** The family's state or its list of phones was drawn again: whatever else shows them should follow. */
  onChange?: () => void;
  /** The Family page is the one on screen. */
  showing: () => boolean;
  /** Go to the Family page. */
  go: () => void;
  /** A page is showing the family's phones, so they are kept up to date. */
  watchingPhones: () => boolean;
}

export interface FamilyUi {
  /** Go to the Family page, with its lists fetched afresh. */
  open(): void;
  /** The Family page has just come on screen: clear what it said last time and fetch its lists. */
  opened(): void;
  /**
   * Ask whether to join the family that scanned or pasted `text` is an invitation to. False if the
   * text isn't a family link or code. With `wait`, the question is held until no dialog is open.
   */
  offer(text: string, wait?: boolean): boolean;
  /** The engine's status changed, or the engine was replaced: draw again, soon. */
  changed(): void;
  /** Sync now, in the background. */
  sync(): Promise<void>;
  /** The family's phones as last loaded (null until they are), and why loading them failed, if it did. */
  phones(): { list: FamilyDevice[] | null; error: string };
  /** Load the family's phones again. Does nothing outside a family. */
  loadPhones(): Promise<void>;
  /** Ask, then remove a phone from the family. `button` is the one that was tapped. */
  removePhone(d: FamilyDevice, button: HTMLElement): Promise<void>;
  /** Make an invitation and show it. Trouble is written to `status`. */
  invite(button: HTMLElement, status: HTMLElement): void;
}

/** How long a background sync may take before the screen says “syncing…”. */
const SLOW_MS = 1000;
const SYNC_EVERY_MS = 30_000;
const INVITE_MS = 24 * 60 * 60_000;
const INVITE_POLL_MS = 4000;

type Status = 'ok' | 'warn' | '';

function setStatus(el: HTMLElement, text: string, state: Status = ''): void {
  el.hidden = !text;
  el.textContent = text;
  el.className = `${el.className.replace(/\b(ok|warn)\b/g, '').trim()} ${state}`.trim();
}

/** What went wrong, as a sentence for the person. */
function failure(err: unknown): string {
  return sentence(err instanceof FamilyError ? err.message : 'Something went wrong');
}

const isBusy = (button: HTMLElement): boolean => button.getAttribute('aria-disabled') === 'true';

/**
 * Run `work` for a button, which shows as unavailable meanwhile and ignores further taps. It stays
 * focusable: a disabled button would drop the keyboard focus.
 */
async function run(button: HTMLElement, work: () => Promise<void>): Promise<void> {
  if (isBusy(button)) return;
  button.setAttribute('aria-disabled', 'true');
  try {
    await work();
  } finally {
    button.removeAttribute('aria-disabled');
  }
}

/** Ask before doing something that can't be taken back. Resolves true only for the confirming button. */
function confirm(opts: { title: string; text: string; yes: string; no: string }): Promise<boolean> {
  const dialog = $<HTMLDialogElement>('confirm-dialog');
  $('confirm-title').textContent = opts.title;
  $('confirm-text').textContent = opts.text;
  $('confirm-yes').textContent = opts.yes;
  $('confirm-no').textContent = opts.no;
  openModal(dialog);
  return new Promise((resolve) => {
    dialog.addEventListener(
      'close',
      () => {
        const yes = dialog.returnValue === 'confirm';
        dialog.returnValue = '';
        resolve(yes);
      },
      { once: true },
    );
  });
}

async function share(data: ShareData): Promise<'shared' | 'cancelled' | 'failed'> {
  try {
    await navigator.share(data);
    return 'shared';
  } catch (err) {
    return (err as DOMException).name === 'AbortError' ? 'cancelled' : 'failed';
  }
}

const canShare = typeof navigator.share === 'function';

export function initFamilyUi(deps: FamilyUiDeps): FamilyUi {

  // ---------- status ----------

  /** The person asked for the sync that is running. */
  let asked = false;
  /** When the sync that is running was first seen. */
  let syncingSince: number | null = null;
  let slowTimer = 0;
  /** The summary last read out, so that only a change is. */
  let said: string | null = null;
  /** The last completed sync the phone list was loaded for. */
  let listedAt: number | null = null;

  function statusView(syncing: boolean): StatusView {
    const now = Date.now();
    if (!syncing) {
      syncingSince = null;
      clearTimeout(slowTimer);
    } else if (syncingSince === null) {
      syncingSince = now;
      clearTimeout(slowTimer);
      slowTimer = window.setTimeout(render, SLOW_MS + 20);
    }
    const slow = syncingSince !== null && now - syncingSince >= SLOW_MS;
    return { showSyncing: asked || slow, online: navigator.onLine, now };
  }

  function render(): void {
    const s = deps.engine().status();
    const view = statusView(s.syncing);
    const active = s.state === 'active';
    const summary = `Family · ${statusSummary(s, view)}`;

    // Above the list of passes.
    const line = $('family-status');
    line.hidden = !active;
    $('family-status-text').textContent = summary;
    line.classList.toggle('warn', needsAttention(s, view));
    $('family-removed').hidden = s.state !== 'removed';
    // On the Family tab, a mark when something is waiting or went wrong.
    const attention = active && needsAttention(s, view);
    $('nav-family').classList.toggle('attention', attention);
    $('nav-family-note').hidden = !attention;
    $('settings-family-hint').textContent = active ? summary : 'Link your family’s phones, so everyone sees the same passes and rides left.';
    $('footer-note').textContent = active
      ? 'Shared only with your family’s phones. No account, no tracking.'
      : 'Your passes stay on this device. No account, no tracking.';
    $('empty-text').textContent = active
      ? 'Add a pass from a screenshot of it, or by pasting its number. It appears on every phone in the family, and its QR code works offline.'
      : 'Add a pass from a screenshot of it, or by pasting its number. It is stored on this device and its QR code works offline. If your family already uses Family Passes, choose Family below to get their passes.';

    // A change that lasts is read out; the moments in between are not.
    if (!active) said = null;
    else if (!s.syncing) {
      if (said !== null && said !== summary) announce(summary);
      said = summary;
    }

    // On the Family page.
    $('family-removed-note').hidden = s.state !== 'removed';
    $('family-none').hidden = s.state !== 'none';
    $('family-active').hidden = !active;
    $('family-sync-text').textContent = statusDetail(s, view);
    if (!active) {
      phones = null;
      recovery = null;
      phonesError = recoveryError = '';
      listedAt = null;
      if (invite) $<HTMLDialogElement>('invite-dialog').close();
      deps.onChange?.();
      return;
    }
    // A sync may have brought a phone's name, or the news of a new phone.
    if (deps.watchingPhones() && s.lastSyncAt !== listedAt) {
      listedAt = s.lastSyncAt;
      void loadPhones();
    }
    deps.onChange?.();
  }

  let scheduled = false;
  /** Draw again once the engine has finished what it is in the middle of. */
  function changed(): void {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      render();
    }, 0);
  }

  function sync(byPerson = false): Promise<void> {
    const engine = deps.engine();
    if (engine.status().state !== 'active') return Promise.resolve();
    if (byPerson) asked = true;
    const done = engine.sync().finally(() => {
      if (byPerson) asked = false;
      render();
    });
    render();
    return done;
  }

  // ---------- the Family page ----------

  let phones: FamilyDevice[] | null = null;
  let phonesError = '';
  let phonesRun = 0;
  let recovery: { exists: boolean; createdAt: number | null } | null = null;
  let recoveryError = '';
  let recoveryRun = 0;
  let storageRun = 0;

  function renderPhones(): void {
    const now = Date.now();
    $('family-phones-loading').hidden = phones !== null || !!phonesError;
    $('family-phones-error').hidden = !phonesError;
    $('family-phones-error-text').textContent = phonesError;
    $('family-phones').replaceChildren(
      ...(phones ?? []).map((d) => {
        const nameId = `phone-${d.id}`;
        const remove = h('button', { type: 'button', class: 'btn compact danger', 'aria-describedby': nameId, text: 'Remove' });
        remove.addEventListener('click', () => void removePhone(d, remove));
        return h(
          'li',
          {},
          h(
            'span',
            { class: 'phone-main' },
            h('span', { class: 'phone-name', id: nameId, text: phoneName(d) }),
            h('span', { class: 'phone-meta', text: phoneJoined(d) }),
            h('span', { class: 'phone-meta', text: phoneSeen(d, now) }),
          ),
          d.current ? h('span', { class: 'chip here', text: 'This phone' }) : remove,
        );
      }),
    );
    deps.onChange?.();
  }

  async function loadPhones(): Promise<void> {
    const engine = deps.engine();
    if (engine.status().state !== 'active') return;
    const mine = ++phonesRun;
    renderPhones();
    try {
      const list = await engine.devices();
      if (mine !== phonesRun) return;
      phones = list;
      phonesError = '';
    } catch (err) {
      if (mine !== phonesRun) return;
      phonesError = failure(err);
    }
    renderPhones();
  }

  async function removePhone(d: FamilyDevice, button: HTMLElement): Promise<void> {
    const yes = await confirm({
      title: removeQuestion(d),
      text: 'It keeps the passes it already has and stops getting changes.',
      yes: 'Remove',
      no: 'Keep',
    });
    if (!yes) return;
    await run(button, async () => {
      try {
        await deps.engine().removeDevice(d.id);
      } catch (err) {
        phonesError = failure(err);
        renderPhones();
        return;
      }
      toast(d.name ? `Removed ${d.name}’s phone.` : 'Removed the phone.');
      await loadPhones();
    });
  }

  function renderRecovery(): void {
    const state = $('family-recovery-state');
    state.hidden = !!recoveryError;
    state.textContent = !recovery ? 'Checking…' : recovery.exists ? (recovery.createdAt ? `Created ${formatDay(recovery.createdAt)}` : 'Created') : 'None yet';
    $('family-recovery-error').hidden = !recoveryError;
    $('family-recovery-error-text').textContent = recoveryError;
    $('recovery-create').hidden = !recovery || recovery.exists;
    $('recovery-replace').hidden = $('recovery-cancel').hidden = !recovery?.exists;
  }

  async function loadRecovery(): Promise<void> {
    const engine = deps.engine();
    if (engine.status().state !== 'active') return;
    const mine = ++recoveryRun;
    renderRecovery();
    try {
      const found = await engine.recoveryStatus();
      if (mine !== recoveryRun) return;
      recovery = found;
      recoveryError = '';
    } catch (err) {
      if (mine !== recoveryRun) return;
      recoveryError = failure(err);
    }
    renderRecovery();
  }

  /** How much of its storage the family uses. Left out when it can't be found out: it is only for information. */
  async function loadStorage(): Promise<void> {
    const line = $('family-storage');
    const engine = deps.engine();
    if (engine.status().state !== 'active') return;
    const mine = ++storageRun;
    try {
      const { used, limit } = await engine.storage();
      if (mine !== storageRun) return;
      line.textContent = `Storage: ${megabytes(used)} of ${megabytes(limit)} used, by the family’s history and photos.`;
      line.hidden = false;
    } catch {
      if (mine === storageRun) line.hidden = true;
    }
  }

  /** Fetch what the page lists for a family. The rest of it works without. */
  function loadLists(): void {
    listedAt = deps.engine().status().lastSyncAt;
    void loadPhones();
    void loadRecovery();
    void loadStorage();
  }

  function opened(): void {
    for (const id of ['family-none-status', 'family-invite-status', 'family-recovery-status']) setStatus($(id), '');
    renderPhones();
    renderRecovery();
    loadLists();
    render();
  }

  function open(): void {
    // Going there fetches the lists (the app calls `opened`); already there, they are fetched again.
    if (deps.showing()) opened();
    else deps.go();
  }

  $('family-status').addEventListener('click', open);
  $('settings-family').addEventListener('click', () => {
    $<HTMLDialogElement>('settings-dialog').close();
    open();
  });
  for (const ok of document.querySelectorAll('.removed-ok')) ok.addEventListener('click', () => deps.engine().dismissRemoved());

  const syncNow = $('family-sync-now');
  syncNow.addEventListener('click', () => void run(syncNow, () => sync(true)));
  $('family-phones-retry').addEventListener('click', () => void loadPhones());
  $('family-recovery-retry').addEventListener('click', () => void loadRecovery());

  const start = $('family-start');
  start.addEventListener('click', () =>
    deps.withUser(
      () =>
        void run(start, async () => {
          const status = $('family-none-status');
          setStatus(status, '');
          try {
            await deps.engine().create();
          } catch (err) {
            setStatus(status, failure(err), 'warn');
            return;
          }
          loadLists();
          render();
          // Straight on to the first invitation: inviting is why the person tapped the button.
          try {
            await showInvite();
          } catch (err) {
            setStatus($('family-invite-status'), failure(err), 'warn');
          }
          // After the invitation is up, so the message shows on top of it, not under it.
          toast('Family sharing is on.');
        }),
    ),
  );

  const leave = $('family-leave');
  leave.addEventListener('click', async () => {
    const yes = await confirm({
      title: 'Leave this family?',
      text: 'Your passes stay on this phone. This phone stops sharing with the family.',
      yes: 'Leave',
      no: 'Stay',
    });
    if (!yes) return;
    await run(leave, async () => {
      await deps.engine().leave();
      render();
      toast('You left the family. Your passes are still on this phone.');
    });
  });

  // ---------- inviting a phone ----------

  const inviteDialog = $<HTMLDialogElement>('invite-dialog');
  const inviteStatus = $('invite-status');
  /** The invitation on screen: its link, when it stops working, and the phones the family had before it. */
  let invite: { link: string; deadline: number; known: Set<string> | null } | null = null;
  let inviteTick = 0;
  let invitePoll = 0;

  function stopInvite(): void {
    clearInterval(inviteTick);
    clearInterval(invitePoll);
    invite = null;
    // The link holds the family's key: it isn't left in the page.
    $('invite-qr').replaceChildren();
    $<HTMLInputElement>('invite-link').value = '';
    $('invite-link-field').hidden = true;
  }

  function tickInvite(): void {
    if (!invite) return;
    const left = invite.deadline - Date.now();
    if (left > 0) {
      $('invite-countdown').textContent = `${timeLeft(left)} left.`;
      return;
    }
    stopInvite();
    $('invite-live').hidden = true;
    $('invite-expired').hidden = false;
    setStatus(inviteStatus, '');
    announce('This invitation has expired.');
  }

  /** Has a phone joined since the invitation was made? Then the job is done. */
  async function pollInvite(): Promise<void> {
    const current = invite;
    if (!current) return;
    let list: FamilyDevice[];
    try {
      list = await deps.engine().devices();
    } catch {
      return; // offline for a moment, or removed (which closes the dialog by itself)
    }
    if (invite !== current) return;
    const ids = list.map((d) => d.id);
    if (!current.known) current.known = new Set(ids);
    if (ids.every((id) => current.known!.has(id))) return;
    inviteDialog.close();
    await sync(); // brings the new phone's name and passes
    toast('A new phone joined the family.');
    void loadPhones();
  }

  /** Make an invitation and show it. Throws FamilyError if the server couldn't be asked. */
  async function showInvite(): Promise<void> {
    const engine = deps.engine();
    const [made, list] = await Promise.all([engine.invite(), engine.devices().catch(() => null)]);
    stopInvite();
    // Counted from now on this phone's clock, in case it disagrees with the server's.
    const left = made.expiresAt - Date.now();
    const deadline = Date.now() + (left > 0 && left <= INVITE_MS ? left : INVITE_MS);
    invite = { link: made.link, deadline, known: list && new Set(list.map((d) => d.id)) };
    $('invite-qr').innerHTML = qrSvg(made.link); // generated from module coordinates only
    $('invite-live').hidden = false;
    $('invite-expired').hidden = true;
    setStatus(inviteStatus, '');
    tickInvite();
    inviteTick = window.setInterval(tickInvite, 1000);
    invitePoll = window.setInterval(() => void pollInvite(), INVITE_POLL_MS);
    if (!inviteDialog.open) openModal(inviteDialog);
  }

  function inviteFrom(button: HTMLElement, status: HTMLElement): void {
    void run(button, async () => {
      setStatus(status, '');
      try {
        await showInvite();
      } catch (err) {
        setStatus(status, failure(err), 'warn');
      }
    });
  }

  $('family-invite').addEventListener('click', () => inviteFrom($('family-invite'), $('family-invite-status')));
  $('invite-new').addEventListener('click', () => inviteFrom($('invite-new'), inviteStatus));
  inviteDialog.addEventListener('close', () => {
    if (!inviteDialog.open) stopInvite();
  });

  async function copyInvite(): Promise<void> {
    if (!invite) return;
    if (await copyText(invite.link)) {
      setStatus(inviteStatus, 'Link copied. Paste it into a message to the other person.', 'ok');
      return;
    }
    // Copying was refused: offer the link to copy by hand.
    const field = $<HTMLInputElement>('invite-link');
    field.value = invite.link;
    $('invite-link-field').hidden = false;
    field.select();
    setStatus(inviteStatus, 'Couldn’t copy. Press and hold the link below to copy it.', 'warn');
  }

  $('invite-copy').addEventListener('click', () => void copyInvite());
  const inviteShare = $('invite-share');
  inviteShare.hidden = !canShare;
  inviteShare.addEventListener('click', async () => {
    if (!invite) return;
    const text = 'Join our family in Family Passes. This link works once, for 24 hours.';
    if ((await share({ title: 'Family Passes', text, url: invite.link })) === 'failed') await copyInvite();
  });

  // ---------- joining a family ----------

  const joinDialog = $<HTMLDialogElement>('join-dialog');
  const joinInput = $<HTMLInputElement>('join-input');
  const joinInputError = $('join-input-error');

  function setJoinInputError(text: string): void {
    joinInputError.textContent = text;
    if (text) joinInput.setAttribute('aria-invalid', 'true');
    else joinInput.removeAttribute('aria-invalid');
  }

  $('family-join').addEventListener('click', () => {
    joinInput.value = '';
    setJoinInputError('');
    openModal(joinDialog);
  });
  $('join-close').addEventListener('click', () => joinDialog.close());
  $('join-scan').addEventListener('click', () => deps.scan());
  joinInput.addEventListener('input', () => setJoinInputError(''));
  $('join-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = joinInput.value;
    if (offer(text)) {
      joinInput.value = ''; // it holds the family's key
      return;
    }
    const payload = extractPayload(text);
    if (payload) {
      // A phone-to-phone sync link: not an invitation, but there is no doubt what to do with it.
      joinDialog.close();
      deps.receiveSync(payload);
      return;
    }
    setJoinInputError(text.trim() ? 'That isn’t an invitation link or a recovery code. Paste all of it.' : 'Paste the invitation link or the recovery code here first.');
    joinInput.focus();
  });

  const confirmDialog = $<HTMLDialogElement>('join-confirm');
  const joinStatus = $('join-status');
  const joinYes = $('join-yes');
  const joinNo = $('join-no');
  /** What the open confirmation is for. */
  let joining: { payload: string; kind: JoinKind; link: string } | null = null;

  function showConfirmation(next: NonNullable<typeof joining>): void {
    joining = next;
    const member = deps.engine().status().state === 'active';
    const tab = !member && isIosBrowserTab(navigator, matchMedia('(display-mode: standalone)').matches);
    $('join-confirm-title').textContent = member ? 'Already in a family' : 'Join this family?';
    $('join-confirm-text').textContent = member
      ? 'This phone is already in a family. To join another, leave this one first (Family → Leave this family).'
      : 'This phone’s passes will be shared with the family, and the family’s passes will appear here.';
    $('join-ios').hidden = !tab;
    joinYes.hidden = member;
    joinYes.textContent = tab ? 'Join here' : 'Join';
    joinNo.textContent = member ? 'OK' : 'Not now';
    setStatus(joinStatus, '');
    if (confirmDialog.open) confirmDialog.close();
    openModal(confirmDialog);
  }

  function offer(text: string, wait = false): boolean {
    const found = parseFamilyLink(text);
    if (!found) return false;
    const kind: JoinKind = /#(join|recover)=/.test(text) ? found.kind : 'code';
    const link = `${deps.appUrl()}#${found.kind}=${found.payload}`;
    const show = () => {
      if (joinDialog.open) joinDialog.close();
      showConfirmation({ payload: found.payload, kind, link });
    };
    if (wait) deps.whenClear(show);
    else show();
    return true;
  }

  joinNo.addEventListener('click', () => {
    if (!isBusy(joinYes)) confirmDialog.close();
  });
  confirmDialog.addEventListener('cancel', (e) => {
    // Not while the answer is on its way: the invitation may already be used up.
    if (isBusy(joinYes)) e.preventDefault();
  });
  confirmDialog.addEventListener('close', () => {
    // The event comes a moment after the dialog closed: by then it may be open again for another link.
    if (!confirmDialog.open) joining = null;
  });
  $('join-copy').addEventListener('click', async () => {
    if (!joining) return;
    const copied = await copyText(joining.link);
    setStatus(joinStatus, copied ? 'Link copied. Paste it in Family Passes on your home screen.' : 'Couldn’t copy the link.', copied ? 'ok' : 'warn');
  });
  joinYes.addEventListener('click', () =>
    deps.withUser(
      () =>
        void run(joinYes, async () => {
          const wanted = joining;
          if (!wanted) return;
          const label = joinYes.textContent;
          joinYes.textContent = 'Joining…';
          setStatus(joinStatus, '');
          let via: 'invite' | 'recovery';
          try {
            via = await deps.engine().join(wanted.payload);
          } catch (err) {
            const known = err instanceof FamilyError ? err : new FamilyError('failed', 'Something went wrong');
            setStatus(joinStatus, joinFailure(known.code, known.message, wanted.kind), 'warn');
            return;
          } finally {
            joinYes.textContent = label;
          }
          confirmDialog.close();
          open();
          toast(via === 'recovery' ? 'You’re back in the family.' : 'You’ve joined the family.');
        }),
    ),
  );

  // ---------- the recovery code ----------

  const recoveryDialog = $<HTMLDialogElement>('recovery-dialog');
  const recoveryStatus = $('recovery-status');
  const recoveryNote = $('recovery-note');
  /** The code on screen. It is shown this once, so the dialog doesn't close until the person says it is saved. */
  let shown: { code: string; link: string } | null = null;

  function makeRecovery(button: HTMLElement): void {
    void run(button, async () => {
      const status = $('family-recovery-status');
      setStatus(status, '');
      try {
        shown = await deps.engine().createRecovery();
      } catch (err) {
        setStatus(status, failure(err), 'warn');
        return;
      }
      $('recovery-code').textContent = shown.code;
      $('recovery-qr').innerHTML = qrSvg(shown.link); // generated from module coordinates only
      $('recovery-date').textContent = `Created ${formatDay(Date.now())}`;
      recoveryNote.classList.remove('shown');
      setStatus(recoveryStatus, '');
      document.documentElement.classList.add('print-recovery');
      openModal(recoveryDialog);
    });
  }

  $('recovery-create').addEventListener('click', () => makeRecovery($('recovery-create')));
  $('recovery-replace').addEventListener('click', async () => {
    const yes = await confirm({
      title: 'Replace the recovery code?',
      text: 'A new code is made, and the old one stops working. Whoever saved the old one will need the new one.',
      yes: 'Replace',
      no: 'Keep it',
    });
    if (yes) makeRecovery($('recovery-replace'));
  });
  const recoveryCancel = $('recovery-cancel');
  recoveryCancel.addEventListener('click', async () => {
    const yes = await confirm({
      title: 'Cancel the recovery code?',
      text: 'The code stops working: nobody can use it to join your family any more. You can create a new one at any time.',
      yes: 'Cancel the code',
      no: 'Keep it',
    });
    if (!yes) return;
    await run(recoveryCancel, async () => {
      const status = $('family-recovery-status');
      setStatus(status, '');
      try {
        await deps.engine().cancelRecovery();
      } catch (err) {
        setStatus(status, failure(err), 'warn');
        return;
      }
      toast('Recovery code cancelled.');
      await loadRecovery();
    });
  });

  const needSaving = () => {
    recoveryNote.classList.add('shown');
    $('recovery-done').focus();
  };
  recoveryDialog.addEventListener('cancel', (e) => {
    e.preventDefault();
    needSaving();
  });
  $('recovery-done').addEventListener('click', () => {
    shown = null;
    recoveryDialog.close();
  });
  recoveryDialog.addEventListener('close', () => {
    if (recoveryDialog.open) return;
    if (shown) {
      // The browser closed it anyway (a second Esc, or no support for closedby): it comes straight back.
      recoveryDialog.showModal();
      needSaving();
      return;
    }
    $('recovery-code').textContent = '';
    $('recovery-qr').replaceChildren();
    document.documentElement.classList.remove('print-recovery');
    void loadRecovery();
  });
  $('recovery-copy').addEventListener('click', async () => {
    if (!shown) return;
    const copied = await copyText(shown.code);
    setStatus(
      recoveryStatus,
      copied ? 'Copied. Paste it somewhere safe, such as a password manager.' : 'Couldn’t copy. Press and hold the code to select it.',
      copied ? 'ok' : 'warn',
    );
  });
  const recoveryShare = $('recovery-share');
  recoveryShare.hidden = !canShare;
  recoveryShare.addEventListener('click', async () => {
    if (!shown) return;
    const text = 'Family Passes recovery code. Keep it private: anyone who has it can join the family.';
    if ((await share({ title: 'Family Passes recovery code', text, url: shown.link })) === 'failed') {
      setStatus(recoveryStatus, 'Couldn’t share it. Copy or print it instead.', 'warn');
    }
  });
  $('recovery-print').addEventListener('click', () => window.print());

  // ---------- when to sync ----------

  window.addEventListener('online', () => void sync());
  window.addEventListener('offline', render);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void sync();
  });
  window.setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    void sync();
    render(); // “synced 2 minutes ago” moves on
    if (deps.showing() && phones) renderPhones();
  }, SYNC_EVERY_MS);

  render();
  void sync();

  return {
    open,
    opened,
    offer,
    changed,
    sync: () => sync(),
    phones: () => ({ list: phones, error: phonesError }),
    loadPhones: () => {
      listedAt = deps.engine().status().lastSyncAt;
      return loadPhones();
    },
    removePhone,
    invite: inviteFrom,
  };
}
