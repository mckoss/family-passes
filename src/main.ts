import { registerSW } from 'virtual:pwa-register';
import './style.css';
import { isWhole, WHOLE, type Crop } from './crop';
import { initCropUi } from './cropui';
import { $, announce, copyText, dialogOpen, h, openModal, toast } from './dom';
import { newPhotoId } from './family/crypto';
import { FAMILY_STORAGE_KEY, FamilyEngine, parseFamilyLink } from './family/engine';
import { initFamilyUi, type FamilyUi } from './familyui';
import { formatDate, formatWhen } from './format';
import { stepText, stepWho } from './history';
import { initHistoryUi } from './historyui';
import { initLockUi } from './lockui';
import { readText } from './ocr';
import { parsePassText, type ParsedPass } from './parsepass';
import {
  canUndo,
  countText,
  createPass,
  DEFAULT_RIDES,
  defaultName,
  editPass,
  expiry,
  expiryText,
  formatNumber,
  hasCode,
  history as rideHistory,
  isCounted,
  KIND_LABEL,
  localDay,
  mergePass,
  mergePasses,
  normalizeNumber,
  purchaseDay,
  remainingOf,
  setArchived,
  setRemaining,
  sortPasses,
  undoEvent,
  undoLast,
  useRides,
  type Pass,
  type PassFields,
  type RideEvent,
  type PassKind,
  type Step,
} from './passes';
import { PhotoError, photosForBackup, photoStore, photoUrl, prunePhotos, restorePhotos, shrinkPhoto } from './photos';
import { isPkpass, MAX_PKPASS_BYTES, PkpassError, readPkpass, type PkpassResult } from './pkpass';
import { qrSvg } from './qr';
import { cameraErrorMessage, CameraScanner, decodeImage } from './scan';
import {
  cleanUrl,
  cleanUser,
  DEFAULT_WSF_URL,
  exportFile,
  loadPasses,
  loadSettings,
  parseExport,
  savePasses,
  saveSettings,
} from './store';
import { decodeSync, encodeSync, extractPayload, SYNC_HASH, syncChunks, syncUrl, type SyncData } from './sync';

// ---------- helpers ----------

const ICONS: Record<PassKind, string> = {
  vehicle:
    '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 16v-3.2a2 2 0 0 1 .3-1L6.6 7.6A2 2 0 0 1 8.3 6.6h7.4a2 2 0 0 1 1.7 1l2.3 4.2a2 2 0 0 1 .3 1V16"/><path d="M3 16h18v2.2H3z"/><path d="M5 12.2h14"/><circle cx="7.4" cy="18.6" r="1.6"/><circle cx="16.6" cy="18.6" r="1.6"/></svg>',
  passenger:
    '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="7" r="3.4"/><path d="M5 20.5a7 7 0 0 1 14 0"/></svg>',
  other:
    '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5.5" width="18" height="13" rx="2.4"/><path d="M3 10h18"/><path d="M7 14.5h4.5"/></svg>',
};

function icon(kind: PassKind): HTMLElement {
  const el = h('span', { class: `kind-icon ${kind}` });
  el.innerHTML = ICONS[kind]; // static markup above
  return el;
}

function newId(): string {
  return crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** “A”, “A” and “B”, or “A”, “B” and “C”. */
function nameList(names: string[]): string {
  const quoted = [...new Set(names)].map((n) => `“${n}”`);
  return quoted.length <= 1 ? (quoted[0] ?? '') : `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)}`;
}

// ---------- state ----------

let passes: Pass[] = sortPasses(loadPasses());
let settings = loadSettings();

/** Save the passes and show them. False if the browser refused the write. */
function store(next: Pass[]): boolean {
  const sorted = sortPasses(next);
  if (!savePasses(sorted)) return false;
  passes = sorted;
  render();
  schedulePrune();
  return true;
}

let pruneTimer = 0;

/** Soon after the passes change, throw away the photos none of them uses any more. */
function schedulePrune(): void {
  clearTimeout(pruneTimer);
  pruneTimer = window.setTimeout(() => void prunePhotos(passes), 2000);
}

/** Keep a change made on this phone, and tell the family. Every such change comes through here. */
function commit(next: Pass[]): boolean {
  if (!store(next)) {
    toast('Couldn’t save: this browser’s storage is full or blocked.');
    return false;
  }
  engine.localChanged();
  return true;
}

// ---------- family ----------

let family: FamilyUi | null = null;
/** Counts the engines made: only the latest is live. */
let engineCount = 0;

/**
 * The family engine, reading its state from storage. A new one is started when another tab changes
 * that state, and the one before goes quiet: whatever it was in the middle of saves nothing, draws
 * nothing and sends nothing more, so the two can't write over each other. Anything it didn't finish
 * is found again by the next sync.
 */
function startEngine(): FamilyEngine {
  const mine = ++engineCount;
  const live = () => mine === engineCount;
  return new FamilyEngine({
    // An engine that has been replaced sends nothing more. Its passes may have changed under it:
    // after the phone was erased in another tab the list is empty, and sent on to the family that
    // would read as every pass deleted.
    fetch: (input, init) => (live() ? window.fetch(input, init) : Promise.reject(new TypeError('This engine has been replaced'))),
    storage: {
      getItem: (key) => localStorage.getItem(key),
      setItem: (key, value) => {
        if (live()) localStorage.setItem(key, value);
      },
      removeItem: (key) => {
        if (live()) localStorage.removeItem(key);
      },
    },
    now: Date.now,
    apiBase: '', // the API is at the origin's /api, beside the app, not under it
    appUrl: familyAppUrl,
    getPasses: () => passes,
    // Changes from other phones: saved and shown before returning, and not sent back.
    setPasses: (next) => {
      if (live()) store(next);
    },
    getUser: () => settings.user,
    newId,
    onChange: () => {
      if (!live()) return;
      family?.changed();
      refreshPhoto(); // one the pass on screen was waiting for may have arrived
    },
    // A replaced engine keeps no photo it was still fetching: the phone may have been erased.
    photos: {
      list: () => photoStore.list(),
      get: (id) => photoStore.get(id),
      put: (id, bytes) => (live() ? photoStore.put(id, bytes) : Promise.reject(new Error('This engine has been replaced'))),
    },
  });
}

const familyAppUrl = () => `${location.origin}${import.meta.env.BASE_URL}`;
let engine = startEngine();

/** Another tab changed what is stored: take it all from there again. */
function adoptStorage(familyToo: boolean): void {
  passes = sortPasses(loadPasses());
  settings = loadSettings();
  if (familyToo) engine = startEngine();
  pinLock.adoptStorage(); // the PIN may have been set, changed or turned off there
  render();
  family?.changed();
}

function replacePass(p: Pass): boolean {
  return commit(passes.map((x) => (x.id === p.id ? p : x)));
}

// ---------- routing ----------

function routeId(): string | null {
  const m = /^#\/pass\/(.+)$/.exec(location.hash);
  return m ? decodeURIComponent(m[1]) : null;
}

function currentPass(): Pass | null {
  const id = routeId();
  return id ? (passes.find((p) => p.id === id) ?? null) : null;
}

const passHref = (p: Pick<Pass, 'id'>) => `#/pass/${encodeURIComponent(p.id)}`;

const HISTORY_HASH = '#/history';
const FAMILY_HASH = '#/family';

/** The app's pages. The list of passes, History and Family are side by side; a pass is opened from the list. */
type PageName = 'home' | 'pass' | 'history' | 'family';

function pageNow(): PageName {
  if (currentPass()) return 'pass';
  if (location.hash === HISTORY_HASH) return 'history';
  return location.hash === FAMILY_HASH ? 'family' : 'home';
}

function go(hash: string): void {
  // The list of passes has two addresses, with and without `#/`. Going there from the address of
  // a pass that is gone changes the address too.
  const atHome = !routeId() && location.hash !== HISTORY_HASH && location.hash !== FAMILY_HASH;
  if (location.hash === hash || (hash === '#/' && atHome)) render();
  else location.hash = hash;
}

/** Passes were just copied in from another phone: show the list they are on, if History or Family is showing. */
function showPasses(): void {
  if (shownPage === 'history' || shownPage === 'family') go('#/');
}

/** The page drawn last. Null before the first, and while the app is locked. */
let shownPage: PageName | null = null;

/** The bottom bar's link for each page. A pass belongs to the list of passes. */
const NAV: Record<PageName, string> = { home: 'nav-passes', pass: 'nav-passes', history: 'nav-history', family: 'nav-family' };

function render(): void {
  if (pinLock.locked()) {
    // Behind the PIN lock nothing is drawn (unlocking draws it all again), the pass's name is not
    // in the title, and the screen is not kept on.
    document.title = 'Family Passes';
    void syncWakeLock();
    return;
  }
  const p = currentPass();
  const page = pageNow();
  $('view-home').hidden = page !== 'home';
  $('view-pass').hidden = page !== 'pass';
  $('view-history').hidden = page !== 'history';
  $('view-family').hidden = page !== 'family';
  // Only a pass has a page above it to go back to; the others are reached from the bar at the bottom.
  $('back').hidden = page !== 'pass';
  $('add-open').hidden = page !== 'home';
  for (const id of new Set(Object.values(NAV))) {
    if (id === NAV[page]) $(id).setAttribute('aria-current', 'page');
    else $(id).removeAttribute('aria-current');
  }
  document.title = p ? `${p.name} · Family Passes` : page === 'history' ? 'History · Family Passes' : page === 'family' ? 'Family · Family Passes' : 'Family Passes';
  const opened = page !== shownPage;
  shownPage = page;
  // A page starts at its top, whatever was scrolled to on the one before.
  if (opened) window.scrollTo(0, 0);
  if (p) renderPass(p);
  else {
    // The list of passes is kept drawn under History and Family too, so nothing stale is left in it.
    renderHome();
    if (page === 'history') {
      if (opened) historyUi.opened();
      historyUi.render();
    } else if (page === 'family' && opened) family?.opened();
  }
  void syncWakeLock();
}

// ---------- home ----------

function statusChip(p: Pass, today: string): HTMLElement | null {
  const e = expiry(p, today);
  if (e.state === 'expired') return h('span', { class: 'chip bad', text: 'Expired' });
  if (isCounted(p) && remainingOf(p) === 0) return h('span', { class: 'chip bad', text: p.kind === 'other' ? 'No uses left' : 'No rides left' });
  if (e.state === 'soon') return h('span', { class: 'chip warn', text: expiryText(e.days!) });
  return null;
}

function expiryLine(p: Pass, today: string): string {
  if (!p.expires) return 'No expiration date set';
  const e = expiry(p, today);
  const date = formatDate(p.expires);
  if (e.state === 'expired') return `Expired ${date}`;
  return e.state === 'soon' ? `Expires ${date}` : `Expires ${date} · ${e.days} days`;
}

function passCard(p: Pass, today: string): HTMLElement {
  const chip = p.archived ? null : statusChip(p, today);
  const left = remainingOf(p);
  return h(
    'li',
    {},
    h(
      'a',
      { class: 'pass-card', href: passHref(p) },
      icon(p.kind),
      h(
        'span',
        { class: 'pass-card-main' },
        h('span', { class: 'pass-card-name', text: p.name }),
        h('span', { class: 'pass-card-meta', text: `${KIND_LABEL[p.kind]} · ${expiryLine(p, today)}` }),
        ...(chip ? [chip] : []),
      ),
      // A pass that isn't counted has no number to show here.
      ...(isCounted(p)
        ? [h('span', { class: 'pass-card-count' }, h('strong', { text: String(left) }), h('span', { text: `${countText(p.kind, left).replace(/^\d+ /, '')} left` }))]
        : []),
    ),
  );
}

function renderHome(): void {
  const today = localDay(new Date());
  const active = passes.filter((p) => !p.archived);
  const archived = passes.filter((p) => p.archived);
  $('pass-list').replaceChildren(...active.map((p) => passCard(p, today)));
  $('archived').hidden = archived.length === 0;
  $('archived-summary').textContent = `Archived passes (${archived.length})`;
  $('archived-list').replaceChildren(...archived.map((p) => passCard(p, today)));
  $('empty').hidden = active.length > 0;
  $<HTMLAnchorElement>('buy-link').href = settings.wsfUrl;
}

// ---------- pass view ----------

function stepItem(step: Step, kind: PassKind): HTMLElement {
  const e = step.event;
  const who = stepWho(e);
  return h(
    'li',
    { class: e.undone ? 'undone' : undefined },
    h('span', {}, ...(who ? [h('span', { class: 'who', text: who }), ' '] : []), stepText(step, kind)),
    h('time', { datetime: new Date(e.at).toISOString(), text: formatWhen(e.at) }),
  );
}

function renderPass(p: Pass): void {
  const today = localDay(new Date());
  const left = remainingOf(p);

  // The passes in use, and this one if it is archived.
  const shown = passes.filter((x) => !x.archived || x.id === p.id);
  const nav = $('pass-switch');
  nav.hidden = shown.length < 2;
  nav.replaceChildren(
    ...shown.map((x) =>
      h(
        'a',
        { href: passHref(x), 'aria-current': x.id === p.id ? 'page' : undefined },
        icon(x.kind),
        h('span', { class: 'switch-name', text: x.name }),
        ...(isCounted(x) ? [h('span', { class: 'switch-count', text: String(remainingOf(x)) })] : []),
      ),
    ),
  );

  const counted = isCounted(p);
  const ferry = p.kind !== 'other';
  const coded = hasCode(p);
  $('qr-card').hidden = !coded;
  renderPhoto(p);
  const qr = $('qr');
  if (coded && qr.dataset.number !== p.number) {
    try {
      qr.innerHTML = qrSvg(p.number); // generated from module coordinates only
    } catch {
      qr.replaceChildren(h('p', { class: 'qr-error', text: 'This pass number is too long to show as a QR code.' }));
    }
    qr.dataset.number = p.number;
  }
  qr.setAttribute('aria-label', `QR code for pass ${p.number}`);
  $('number').textContent = formatNumber(p.number);
  $('pass-name').textContent = p.name;
  $('remaining-line').hidden = !counted;
  $('remaining').textContent = countText(p.kind, left);
  $('remaining-of').textContent = `left of ${p.total}`;
  $('notes').hidden = !p.notes;
  $('notes').textContent = p.notes ?? '';

  const e = expiry(p, today);
  const exp = $('expiry');
  exp.textContent = expiryLine(p, today);
  exp.className = `expiry ${e.state}`;
  const boughtOn = purchaseDay(p.order);
  $('bought').hidden = !boughtOn;
  $('bought').textContent = boughtOn ? `Bought ${formatDate(boughtOn)}` : '';

  const notice = $('notice');
  const empty = counted && left === 0;
  let message = '';
  if (p.archived)
    message = ferry
      ? 'Archived. If you think its count is wrong, check it on WSF, correct the count, and move it back to your passes.'
      : 'Archived. Move it back to your passes to use it again.';
  else if (e.state === 'expired') message = ferry ? 'This pass has expired. The terminal will probably reject it.' : 'This pass has expired.';
  else if (empty) message = ferry ? 'No rides left on this pass. Reload it or buy a new one at WSF.' : 'No uses left on this pass.';
  else if (e.state === 'soon') message = `${expiryText(e.days!)}.${counted ? ` Unused ${ferry ? 'rides' : 'uses'} are lost after that.` : ''}`;
  notice.hidden = !message;
  notice.textContent = message;
  notice.className = `notice ${!p.archived && (e.state === 'expired' || empty) ? 'bad' : 'warn'}`;

  // An archived pass is put away: it is checked and corrected, not used.
  $('use-row').hidden = !counted || !!p.archived;
  const archive = $('archive');
  $('archive-row').hidden = !p.archived && !empty;
  archive.textContent = p.archived ? 'Move back to passes' : 'Archive pass';
  archive.classList.toggle('primary', !p.archived);
  renderUseUndo(p);
  $('check').hidden = $('check-hint').hidden = !ferry;
  $('fix-count').hidden = !counted;
  const use = $<HTMLButtonElement>('use');
  use.textContent = ferry ? 'Use 1 ride' : 'Record a use';
  use.disabled = left === 0;

  const log = $('log');
  log.replaceChildren(
    ...rideHistory(p)
      .reverse()
      .map((step) => stepItem(step, p.kind)),
  );
  // Nothing is promised about a history for a pass that isn't counted.
  $('log-empty').hidden = p.events.length > 0 || !counted;
  $('log-empty').textContent = ferry
    ? 'No rides yet. They are listed here with who used them and when.'
    : 'No uses yet. They are listed here with who recorded them and when.';
  log.hidden = p.events.length === 0;
  // Under the rides, how the pass came to be here. (Passes from before this was recorded have no date.)
  const added = $('log-added');
  added.hidden = p.createdAt === 0;
  added.replaceChildren(
    h('span', {}, ...(p.addedBy ? [h('span', { class: 'who', text: p.addedBy }), ' added this pass'] : ['Pass added'])),
    h('time', { datetime: new Date(p.createdAt).toISOString(), text: formatWhen(p.createdAt) }),
  );
  $('log-card').hidden = log.hidden && added.hidden;
  $<HTMLButtonElement>('undo').disabled = !canUndo(p);
  // A pass that isn't counted has nothing to take back.
  $('undo').hidden = !counted && p.events.length === 0;
}

// ---------- the pass's photo ----------

/** The ID of the photo the pass view is showing, if it is showing one. */
let photoShown: string | null = null;

/** Show the pass's photo, if it has one and the picture is on this phone. */
function renderPhoto(p: Pass): void {
  const card = $('photo-open');
  const missing = $('photo-missing');
  const id = p.photo ?? null;
  if (id === photoShown) return;
  // Hidden until the right picture is ready, so that the last pass's photo never shows on this one.
  card.hidden = missing.hidden = true;
  photoShown = null;
  if (!id) return;
  void photoUrl(id).then((url) => {
    if (currentPass()?.photo !== id) return; // the view moved on meanwhile
    card.hidden = !url;
    missing.hidden = !!url;
    if (url) {
      $<HTMLImageElement>('photo-img').src = url;
      photoShown = id;
    } else {
      missing.textContent =
        engine.status().state === 'active'
          ? 'This pass has a photo that hasn’t reached this phone yet. It comes with the next sync.'
          : 'This pass has a photo, but the picture isn’t on this phone.';
    }
  });
}

/** Try again for a photo that wasn't here when the pass was drawn. */
function refreshPhoto(): void {
  const p = currentPass();
  if (p?.photo && photoShown !== p.photo) renderPhoto(p);
}

function bindPhotoView(): void {
  const dialog = $<HTMLDialogElement>('photo-dialog');
  $('photo-open').addEventListener('click', () => {
    $<HTMLImageElement>('photo-full').src = $<HTMLImageElement>('photo-img').src;
    openModal(dialog);
  });
  // A tap anywhere on the picture puts it away again.
  $('photo-full').addEventListener('click', () => dialog.close());
}

/**
 * The use or correction just made on a pass, which the Undo beside "Use" takes back. It belongs
 * to that pass's page and is forgotten when the app goes to another page.
 */
let lastChange: { passId: string; event: RideEvent } | null = null;

/** Record what a use or correction did: say it, and offer its Undo beside "Use". */
function changed(p: Pass, text: string, event?: RideEvent): void {
  lastChange = event ? { passId: p.id, event } : null;
  announce(text);
  render();
}

/** The event `after` added to `before`. */
const addedEvent = (before: Pass, after: Pass): RideEvent | undefined => after.events.find((e) => !before.events.includes(e));

const sameEvent = (a: RideEvent, b: RideEvent) => a.at === b.at && a.by === b.by && a.type === b.type && a.n === b.n;

function renderUseUndo(p: Pass): void {
  const event = lastChange?.passId === p.id ? lastChange.event : undefined;
  // Offered only while that event is still there to take back (another phone may have undone it).
  $('use-undo').hidden = !(event && p.events.some((e) => !e.undone && sameEvent(e, event)));
}

/** "Undo last" in the history: the latest change on this pass. */
function undo(): void {
  const p = currentPass();
  const reverted = p && undoLast(p);
  if (reverted && replacePass(reverted)) changed(reverted, `Undone. ${countText(reverted.kind, remainingOf(reverted))} left.`);
}

/** The Undo beside "Use": exactly the change just made, on this pass. */
function undoShown(): void {
  const p = currentPass();
  const event = lastChange?.passId === p?.id ? lastChange?.event : undefined;
  const reverted = p && event && undoEvent(p, event);
  if (reverted && replacePass(reverted)) changed(reverted, `Undone. ${countText(reverted.kind, remainingOf(reverted))} left.`);
}

function bindPassView(): void {
  $('use').addEventListener('click', () =>
    withUser(() => {
      const p = currentPass();
      if (!p) return;
      // One at a time: a family walking on taps Use once for each of them.
      const used = useRides(p, 1, new Date(), settings.user);
      if (used === p) return;
      const said = p.kind === 'other' ? `Recorded. ${countText(p.kind, remainingOf(used))} left.` : `Used 1 ride. ${remainingOf(used)} left.`;
      if (replacePass(used)) changed(used, said, addedEvent(p, used));
    }),
  );
  $('undo').addEventListener('click', undo);
  $('use-undo').addEventListener('click', undoShown);
  $('archive').addEventListener('click', () => {
    const p = currentPass();
    if (!p) return;
    const next = setArchived(p, !p.archived, new Date());
    if (!replacePass(next)) return;
    if (next.archived) {
      go('#/');
      toast(`Archived “${next.name}”. It’s under Archived passes.`);
    } else {
      toast(`Moved “${next.name}” back to your passes.`);
    }
  });

  $('number').addEventListener('click', async () => {
    const p = currentPass();
    if (p) toast((await copyText(p.number)) ? 'Pass number copied.' : 'Couldn’t copy. Press and hold the number to select it.');
  });

  $('check').addEventListener('click', async () => {
    const p = currentPass();
    if (!p) return;
    const copied = await copyText(p.number);
    // Opened through a link, after the copy: a new tab takes focus away, which would cancel the copy.
    h('a', { href: settings.wsfUrl, target: '_blank', rel: 'noopener' }).click();
    toast(copied ? 'Pass number copied. Paste it on the WSF site.' : 'Couldn’t copy the pass number; copy it from under the QR code.');
  });

  const dialog = $<HTMLDialogElement>('count-dialog');
  const input = $<HTMLInputElement>('count-input');
  $('fix-count').addEventListener('click', () => {
    const p = currentPass();
    if (!p) return;
    input.value = String(remainingOf(p));
    const ferry = p.kind !== 'other';
    $('count-dialog-text').textContent = ferry ? 'Set the rides left to match what WSF shows.' : 'Set the uses left to what the pass really has.';
    $('count-label').textContent = ferry ? 'Rides left' : 'Uses left';
    openModal(dialog);
    input.select();
  });
  $('count-cancel').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    const value = dialog.returnValue;
    dialog.returnValue = '';
    const p = currentPass();
    if (value !== 'save' || !p || input.value === '') return;
    withUser(() => {
      const next = setRemaining(p, Number(input.value), new Date(), settings.user);
      if (next !== p && replacePass(next)) changed(next, `Count set to ${countText(next.kind, remainingOf(next))} left.`, addedEvent(p, next));
    });
  });

  $('edit').addEventListener('click', () => {
    const p = currentPass();
    if (p) openPassDialog(p);
  });
}

// ---------- screen wake lock ----------

// Keeps the screen on while a pass is showing, so the code doesn't dim or lock in the kiosk line.
type Sentinel = { release(): Promise<void>; released: boolean };
let wakeLock: Sentinel | null = null;

async function syncWakeLock(): Promise<void> {
  const want = !!currentPass() && document.visibilityState === 'visible' && !pinLock.locked();
  const api = (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<Sentinel> } }).wakeLock;
  if (!api) return;
  try {
    if (want && (!wakeLock || wakeLock.released)) wakeLock = await api.request('screen');
    else if (!want && wakeLock) {
      const lock = wakeLock;
      wakeLock = null;
      await lock.release();
    }
  } catch {
    /* refused (battery saver, not focused): the pass still works, the screen just follows its normal timeout */
  }
}

// ---------- add / edit dialog ----------

const passDialog = $<HTMLDialogElement>('pass-dialog');
const fNumber = $<HTMLInputElement>('f-number');
const fName = $<HTMLInputElement>('f-name');
const fTotal = $<HTMLInputElement>('f-total');
const fRemaining = $<HTMLInputElement>('f-remaining');
const fExpires = $<HTMLInputElement>('f-expires');
const fOrder = $<HTMLInputElement>('f-order');
const fNotes = $<HTMLTextAreaElement>('f-notes');

/** A picture as it was chosen, and the part of it that the form's photo was made from. */
interface PhotoSource {
  picture: Blob;
  crop: Crop;
}

/**
 * The photo in the form: the one the pass has (`id`), or one just chosen or cropped and not stored
 * yet (`fresh`), or neither. `url` shows whichever it is. `source` is what a fresh one was cut
 * from, so that cropping again starts from the whole picture and not from the last cut.
 */
let formPhoto: { id: string | null; fresh: Uint8Array | null; url: string | null; source: PhotoSource | null } = { id: null, fresh: null, url: null, source: null };
const cropUi = initCropUi();
/** Counts photos chosen in the form: a slow one that is overtaken is dropped. */
let photoRun = 0;
/** True while a save is waiting for the photo to be stored, so a second tap doesn't save twice. */
let saving = false;

/** The pass being edited, or null when adding. */
let editing: Pass | null = null;
/** In the add form, counts follow the type's default until the rider changes them. */
let totalTouched = false;
let remainingTouched = false;
let formSnapshot = '';
let importRun = 0;

function getKind(): PassKind {
  const value = document.querySelector<HTMLInputElement>('input[name="kind"]:checked')?.value;
  return value === 'vehicle' || value === 'other' ? value : 'passenger';
}

function setKind(kind: PassKind): void {
  document.querySelector<HTMLInputElement>(`input[name="kind"][value="${kind}"]`)!.checked = true;
}

function formState(): string {
  const photo = formPhoto.fresh ? `new ${photoRun}` : formPhoto.id;
  return JSON.stringify([fNumber.value, getKind(), fName.value, fTotal.value, fRemaining.value, fExpires.value, fOrder.value, fNotes.value, photo]);
}

/** The form asks different things of a ferry pass and of any other pass. */
function showKind(): void {
  const other = getKind() === 'other';
  $('kind-hint').hidden = !other;
  $('f-number-label').textContent = other ? 'Number or code (optional)' : 'Pass number';
  $('f-number-hint').hidden = !other;
  fNumber.required = !other;
  // A ferry pass number is all digits; anything can be in another pass's code.
  fNumber.inputMode = other ? 'text' : 'numeric';
  fName.placeholder = other ? 'e.g. Zoo membership' : 'e.g. Car, Mukilteo–Clinton';
  $('f-total-label').textContent = other ? 'Uses on the pass (optional)' : 'Rides on the pass';
  $('f-remaining-label').textContent = other ? 'Uses left' : 'Rides left';
  $('f-total-hint').hidden = !other;
  fTotal.required = !other;
  fTotal.min = other ? '0' : '1';
  // "Uses left" means nothing for a pass that isn't counted.
  const counted = !other || Number(fTotal.value) > 0;
  $('f-remaining-field').hidden = !counted;
  fRemaining.required = counted;
  // A count just given to a pass that had none starts full.
  if (counted && fRemaining.value === '') fRemaining.value = fTotal.value;
  $('f-order-field').hidden = other;
  validateNumber();
}

function applyKindDefaults(): void {
  if (!editing) {
    const rides = DEFAULT_RIDES[getKind()];
    if (!totalTouched) fTotal.value = rides ? String(rides) : '';
    if (!remainingTouched) fRemaining.value = fTotal.value;
  }
  showKind();
}

function setPhotoStatus(text: string, state: 'busy' | 'ok' | 'warn' | '' = ''): void {
  const el = $('f-photo-status');
  el.hidden = !text;
  el.textContent = text;
  el.className = `import-status ${state}`;
}

/** Put a photo in the form, or take it out with nulls. A picture just chosen gets a preview of its own. */
function setFormPhoto(id: string | null, fresh: Uint8Array | null, source: PhotoSource | null = null): void {
  if (formPhoto.fresh && formPhoto.url) URL.revokeObjectURL(formPhoto.url);
  const url = fresh ? URL.createObjectURL(new Blob([new Uint8Array(fresh)], { type: 'image/jpeg' })) : null;
  formPhoto = { id, fresh, url, source };
  const preview = $<HTMLImageElement>('f-photo-preview');
  const run = photoRun;
  const show = (src: string | null) => {
    if (run !== photoRun) return;
    preview.hidden = !src;
    if (src) preview.src = src;
    else preview.removeAttribute('src');
  };
  show(url);
  // The pass's own photo is read from this phone's store, which takes a moment.
  if (id && !fresh) void photoUrl(id).then(show);
  const has = !!(id || fresh);
  $('f-photo-add').textContent = has ? 'Change photo' : 'Add a photo';
  $('f-photo-crop').hidden = !has;
  $('f-photo-remove').hidden = !has;
}

/** A picture was chosen for the pass: make it small enough, and read its code if the form has no number yet. */
async function choosePhoto(file: Blob): Promise<void> {
  const run = ++photoRun;
  setPhotoStatus('Preparing the photo…', 'busy');
  let bytes: Uint8Array;
  try {
    bytes = await shrinkPhoto(file);
  } catch (err) {
    if (run !== photoRun || !passDialog.open) return;
    setPhotoStatus(err instanceof PhotoError ? err.message : 'That picture couldn’t be read.', 'warn');
    return;
  }
  if (run !== photoRun || !passDialog.open) return;
  setFormPhoto(null, bytes, { picture: file, crop: WHOLE });
  setPhotoStatus('');
  if (normalizeNumber(fNumber.value)) return;
  // A photo of a card often shows its QR code: save the typing.
  const code = await decodeImage(file).catch(() => null);
  if (run !== photoRun || !passDialog.open || !code || normalizeNumber(fNumber.value)) return;
  if (parseFamilyLink(code) || extractPayload(code)) return; // a Family Passes code, not a pass's
  fNumber.value = code;
  if (validateNumber()) setPhotoStatus('Found a QR code in the photo and filled in the number. Check it.', 'ok');
}

/** Keep only a part of the form's photo: ask which part, then make the photo again from it. */
async function cropPhoto(): Promise<void> {
  const run = photoRun;
  // What to cut from: the picture chosen a moment ago, as it came; else the pass's own photo.
  let source = formPhoto.source;
  if (!source) {
    const bytes = formPhoto.fresh ?? (formPhoto.id ? await photoStore.get(formPhoto.id).catch(() => null) : null);
    if (run !== photoRun || !passDialog.open) return;
    if (!bytes) {
      setPhotoStatus('The photo isn’t on this phone yet, so it can’t be cropped here.', 'warn');
      return;
    }
    source = { picture: new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }), crop: WHOLE };
  }
  const crop = await cropUi.choose(source.picture, source.crop);
  if (!crop || run !== photoRun || !passDialog.open) return;
  if (isWhole(crop) && isWhole(source.crop)) return; // nothing cut away, as before
  const mine = ++photoRun;
  setPhotoStatus('Preparing the photo…', 'busy');
  let bytes: Uint8Array;
  try {
    bytes = await shrinkPhoto(source.picture, crop);
  } catch (err) {
    if (mine !== photoRun || !passDialog.open) return;
    setPhotoStatus(err instanceof PhotoError ? err.message : 'That picture couldn’t be read.', 'warn');
    return;
  }
  if (mine !== photoRun || !passDialog.open) return;
  setFormPhoto(null, bytes, { picture: source.picture, crop });
  setPhotoStatus('');
}

function setImportStatus(text: string, state: 'busy' | 'ok' | 'warn' | '' = ''): void {
  const el = $('import-status');
  el.hidden = !text;
  el.textContent = text;
  el.className = `import-status ${state}`;
}

function showDiscardPrompt(show: boolean): void {
  $('discard-note').classList.toggle('shown', show);
  $('pass-discard').hidden = !show;
  if (show) $('pass-discard').focus();
}

function openPassDialog(p: Pass | null): void {
  editing = p;
  importRun++;
  totalTouched = remainingTouched = false;
  $('pass-dialog-title').textContent = p ? 'Edit pass' : 'Add a pass';
  $('import').hidden = !!p;
  $('pass-delete').hidden = !p;
  setImportStatus('');
  setPhotoStatus('');
  showDiscardPrompt(false);
  fNumber.setCustomValidity('');
  photoRun++;
  saving = false;
  setFormPhoto(p?.photo ?? null, null);
  if (p) {
    fNumber.value = hasCode(p) ? p.number : '';
    setKind(p.kind);
    fName.value = p.name;
    fTotal.value = isCounted(p) ? String(p.total) : '';
    fRemaining.value = isCounted(p) ? String(remainingOf(p)) : '';
    fExpires.value = p.expires ?? '';
    fOrder.value = p.order;
    fNotes.value = p.notes ?? '';
    showKind();
  } else {
    fNumber.value = fName.value = fExpires.value = fOrder.value = fNotes.value = '';
    // The usual set is one vehicle pass and one passenger pass, so offer whichever is missing.
    setKind(passes.some((x) => x.kind === 'vehicle') && !passes.some((x) => x.kind === 'passenger') ? 'passenger' : 'vehicle');
    applyKindDefaults();
  }
  formSnapshot = formState();
  openModal(passDialog);
}

function validateNumber(): boolean {
  const number = normalizeNumber(fNumber.value);
  const clash = number ? passes.find((x) => x.number === number && x.id !== editing?.id) : undefined;
  // Only a pass that isn't a ferry pass can do without a number.
  const missing = !number && getKind() !== 'other';
  fNumber.setCustomValidity(
    missing ? 'Enter the pass number, or read it from an image.' : clash ? `This pass is already saved as “${clash.name}”.` : '',
  );
  return !fNumber.validationMessage;
}

function applyParsed(number: string | null, parsed: ParsedPass): void {
  if (number) fNumber.value = number;
  if (parsed.kind) setKind(parsed.kind);
  if (parsed.total) {
    fTotal.value = String(parsed.total);
    totalTouched = true;
  }
  applyKindDefaults();
  if (parsed.name) fName.value = parsed.name;
  if (parsed.expires) fExpires.value = parsed.expires;
  if (parsed.order) fOrder.value = parsed.order;
  validateNumber();
}

async function importImage(file: Blob): Promise<void> {
  const run = ++importRun;
  setImportStatus('Reading the image…', 'busy');
  const [qr, text] = await Promise.allSettled([decodeImage(file), readText(file)]);
  if (run !== importRun || !passDialog.open) return; // superseded, or the dialog was closed meanwhile
  const scanned = qr.status === 'fulfilled' ? qr.value : null;
  if (scanned && parseFamilyLink(scanned)) {
    // A picture of a family invitation.
    passDialog.close();
    family?.offer(scanned);
    return;
  }
  const payload = scanned ? extractPayload(scanned) : null;
  if (payload) {
    // A picture of another phone's sync code, not of a pass.
    passDialog.close();
    receive(payload);
    return;
  }
  const parsed = text.status === 'fulfilled' ? parsePassText(text.value) : {};
  const number = (qr.status === 'fulfilled' ? qr.value : null) ?? parsed.number ?? null;
  const fromQr = qr.status === 'fulfilled' && !!qr.value;
  applyParsed(number, parsed);
  const details = !!(parsed.total || parsed.expires || parsed.name);
  if (!number && !details) {
    setImportStatus('Couldn’t find a pass in that image. Try a sharper screenshot, or type the pass number.', 'warn');
  } else if (!number) {
    setImportStatus('Read the pass details, but couldn’t find its number. Type the pass number.', 'warn');
  } else if (!fromQr) {
    setImportStatus('Couldn’t read the QR code, so the number comes from the printed text. Check it digit by digit.', 'warn');
  } else if (text.status === 'rejected') {
    const why = navigator.onLine ? '' : ' while offline';
    setImportStatus(`Read the pass number from the QR code. The text couldn’t be read${why}, so fill in the rest.`, 'warn');
  } else if (!details) {
    setImportStatus('Read the pass number from the QR code. Fill in the rest.', 'ok');
  } else {
    setImportStatus('Read the pass from the image. Check the details before saving.', 'ok');
  }
}

/** Read an Apple Wallet pass file, which states the pass's details outright. */
async function importPkpass(file: Blob): Promise<void> {
  const run = ++importRun;
  setImportStatus('Reading the wallet file…', 'busy');
  let result: PkpassResult;
  try {
    if (file.size > MAX_PKPASS_BYTES) throw new PkpassError('That file is too large to be a wallet pass.');
    result = await readPkpass(new Uint8Array(await file.arrayBuffer()));
  } catch (err) {
    if (run !== importRun || !passDialog.open) return;
    setImportStatus(err instanceof PkpassError ? err.message : 'That file couldn’t be read.', 'warn');
    return;
  }
  if (run !== importRun || !passDialog.open) return;
  const { number, qr, parsed } = result;
  applyParsed(number, parsed);
  if (!number) {
    setImportStatus('Read the pass details, but the file has no code in it. Type the pass number.', 'warn');
  } else if (!qr) {
    setImportStatus('Read the pass, but it uses a barcode that isn’t a QR code. This app shows a QR code, which may not scan.', 'warn');
  } else {
    setImportStatus('Read the pass from the Apple Wallet file. Check the details before saving.', 'ok');
  }
}

/** Import whatever was chosen: a wallet pass file, or else a picture of a pass. */
async function importFile(file: File): Promise<void> {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  await (isPkpass(file, head) ? importPkpass(file) : importImage(file));
}

/** As much of the browser's own file picker as is used here. Not every browser has it. */
type OpenFilePicker = (options: {
  id: string;
  startIn: string;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<{ getFile(): Promise<File> }[]>;

/** Set once the browser's own file picker has failed, so the plain one is used from then on. */
let walletPickerFailed = false;

/**
 * Ask for a wallet pass file. Where the browser can be told where to look, the picker opens in
 * Downloads, which is where the file from WSF lands, and offers wallet files. Elsewhere it is the
 * phone's ordinary file picker, asked for wallet files.
 */
async function chooseWalletFile(): Promise<void> {
  const input = $<HTMLInputElement>('wallet-file');
  const pick = (window as { showOpenFilePicker?: OpenFilePicker }).showOpenFilePicker;
  if (!pick || walletPickerFailed) {
    input.click();
    return;
  }
  try {
    const [handle] = await pick.call(window, {
      id: 'wallet-pass', // the browser remembers the folder last chosen from, under this name
      startIn: 'downloads',
      types: [{ description: 'Wallet pass', accept: { 'application/vnd.apple.pkpass': ['.pkpass'] } }],
    });
    void importFile(await handle.getFile());
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return; // closed without choosing
    // Refused before it opened, most likely. The tap may still count for the plain picker; if it
    // no longer does, the next tap goes straight there.
    walletPickerFailed = true;
    input.click();
  }
}

function imageFrom(data: DataTransfer | null): File | null {
  for (const item of data?.items ?? []) {
    if (item.kind === 'file' && item.type.startsWith('image/')) return item.getAsFile();
  }
  return null;
}

function bindPassDialog(): void {
  $('add-open').addEventListener('click', () => openPassDialog(null));
  $('empty-add').addEventListener('click', () => openPassDialog(null));

  // Two inputs, because what an input asks for decides which picker the phone opens: pictures
  // alone open the photo picker, anything else the file browser. Whichever one a file comes
  // through, it is read as what it is.
  for (const id of ['image-file', 'wallet-file']) {
    const file = $<HTMLInputElement>(id);
    file.addEventListener('change', () => {
      const f = file.files?.[0];
      file.value = '';
      if (f) void importFile(f);
    });
  }
  $('image-btn').addEventListener('click', () => $<HTMLInputElement>('image-file').click());
  $('wallet-btn').addEventListener('click', () => void chooseWalletFile());

  // Pasting a screenshot anywhere starts an import, opening the add form if needed.
  document.addEventListener('paste', (e) => {
    const image = imageFrom(e.clipboardData);
    if (!image) return;
    const other = document.querySelector('dialog[open]');
    if (other && other !== passDialog) return;
    if (passDialog.open && editing) return;
    e.preventDefault();
    if (!passDialog.open) openPassDialog(null);
    void importImage(image);
  });

  for (const radio of document.querySelectorAll<HTMLInputElement>('input[name="kind"]')) {
    radio.addEventListener('change', applyKindDefaults);
  }
  fTotal.addEventListener('input', () => {
    totalTouched = true;
    applyKindDefaults();
  });

  const photoFile = $<HTMLInputElement>('f-photo-file');
  $('f-photo-add').addEventListener('click', () => photoFile.click());
  photoFile.addEventListener('change', () => {
    const f = photoFile.files?.[0];
    photoFile.value = '';
    if (f) void choosePhoto(f);
  });
  $('f-photo-crop').addEventListener('click', () => void cropPhoto());
  $('f-photo-remove').addEventListener('click', () => {
    photoRun++;
    setFormPhoto(null, null);
    setPhotoStatus('');
  });
  fRemaining.addEventListener('input', () => (remainingTouched = true));
  fNumber.addEventListener('input', validateNumber);

  $('pass-form').addEventListener('submit', async (e) => {
    e.preventDefault(); // the dialog is closed below, only once the pass is stored
    if (saving) return;
    if (!validateNumber()) {
      fNumber.reportValidity();
      return;
    }
    if (!settings.user) {
      askName(() => $<HTMLFormElement>('pass-form').requestSubmit());
      return;
    }
    // A photo just chosen is stored first, under a new ID, so that the pass never names a picture
    // that isn't there. If the pass then isn't saved, the picture is tidied away as a leftover.
    let photo = formPhoto.id;
    if (formPhoto.fresh) {
      saving = true;
      photo = newPhotoId();
      try {
        await photoStore.put(photo, formPhoto.fresh);
      } catch {
        setPhotoStatus('Couldn’t keep the photo: this browser’s storage is full or blocked. Remove the photo to save the pass without it.', 'warn');
        return;
      } finally {
        saving = false;
      }
      if (!passDialog.open) return;
    }
    const kind = getKind();
    const fields: PassFields = {
      kind,
      name: fName.value.trim() || defaultName(kind),
      number: fNumber.value,
      total: Number(fTotal.value),
      remaining: Number(fRemaining.value),
      expires: fExpires.value || null,
      order: fOrder.value,
      notes: fNotes.value,
      photo,
    };
    const now = new Date();
    if (editing) {
      // The pass as it is now: the family may have added rides to it while the form was open.
      const current = passes.find((x) => x.id === editing!.id);
      if (!current) {
        passDialog.close();
        toast('That pass was deleted on another phone while you were editing it.');
        return;
      }
      const next = editPass(current, fields, now, settings.user);
      if (!replacePass(next)) return;
      passDialog.close();
      toast('Changes saved.');
    } else {
      const p = createPass(fields, now, newId(), settings.user);
      if (!commit([...passes, p])) return;
      passDialog.close();
      go(passHref(p));
      toast(kind === 'other' ? 'Pass saved.' : 'Pass saved. It’s ready to show at the terminal.');
    }
  });

  // Esc and the back gesture: keep a form with changes open until they are discarded on purpose.
  passDialog.addEventListener('cancel', (e) => {
    if (formState() === formSnapshot) return;
    e.preventDefault();
    showDiscardPrompt(true);
  });
  $('pass-cancel').addEventListener('click', () => {
    if (formState() === formSnapshot) passDialog.close();
    else showDiscardPrompt(true);
  });
  $('pass-discard').addEventListener('click', () => passDialog.close());
  passDialog.addEventListener('close', () => {
    importRun++;
    photoRun++;
    editing = null;
    setFormPhoto(null, null); // lets go of the preview of a picture that wasn't saved
  });

  const del = $<HTMLDialogElement>('delete-dialog');
  $('pass-delete').addEventListener('click', () => {
    if (!editing) return;
    $('delete-name').textContent = editing.name;
    const photo = editing.photo ? ', with its photo' : '';
    $('delete-what').textContent =
      editing.kind === 'other'
        ? `and its history will be removed from this device${photo}.`
        : `and its ride history will be removed from this device${photo}. If it still has rides on it, save the pass number somewhere first.`;
    $('delete-family').hidden = engine.status().state !== 'active';
    openModal(del);
  });
  del.addEventListener('close', () => {
    const value = del.returnValue;
    del.returnValue = '';
    const p = editing;
    if (value !== 'delete' || !p) return;
    if (!commit(passes.filter((x) => x.id !== p.id))) return;
    passDialog.close();
    go('#/');
    toast(`Deleted “${p.name}”.`);
  });
}

// ---------- settings and backup ----------

function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function bindSettings(): void {
  const dialog = $<HTMLDialogElement>('settings-dialog');
  const url = $<HTMLInputElement>('wsf-url');
  const user = $<HTMLInputElement>('user-name');
  $('settings-open').addEventListener('click', () => {
    url.value = settings.wsfUrl;
    user.value = settings.user;
    openModal(dialog);
  });
  const saveUser = () => {
    const name = cleanUser(user.value) || settings.user; // a name can be changed, not removed
    user.value = name;
    if (name === settings.user) return;
    settings = { ...settings, user: name };
    saveSettings(settings);
    engine.localChanged(); // the family's list of phones shows the name
  };
  user.addEventListener('change', saveUser);
  const saveUrl = () => {
    const wsfUrl = cleanUrl(url.value);
    url.value = wsfUrl;
    if (wsfUrl === settings.wsfUrl) return;
    settings = { ...settings, wsfUrl };
    saveSettings(settings);
  };
  url.addEventListener('change', saveUrl);
  $('wsf-url-reset').addEventListener('click', () => {
    url.value = DEFAULT_WSF_URL;
    saveUrl();
  });
  dialog.addEventListener('close', () => {
    saveUrl();
    saveUser();
    render();
  });

  $('export').addEventListener('click', async () => {
    const now = new Date();
    const json = JSON.stringify(exportFile(passes, now, await photosForBackup(passes)), null, 2);
    download(new Blob([json], { type: 'application/json' }), `ferry-passes-${localDay(now)}.json`);
  });

  const file = $<HTMLInputElement>('backup-file');
  $('import-backup').addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const f = file.files?.[0];
    file.value = '';
    if (!f) return;
    let message: string;
    try {
      const backup = parseExport(await f.text());
      // The photos first, so that a pass restored a moment later finds its picture.
      const lost = await restorePhotos(backup.photos);
      const r = mergePasses(passes, backup.passes);
      if (r.added.length + r.updated.length === 0) {
        message = r.unchanged ? 'Nothing new in that backup.' : 'That backup has no passes in it.';
      } else {
        if (!commit(r.passes)) return;
        const parts = [r.added.length && `${r.added.length} added`, r.updated.length && `${r.updated.length} updated`].filter(Boolean);
        message = `Backup restored: ${parts.join(', ')}.`;
      }
      if (lost) message += ` ${lost === 1 ? 'A photo' : `${lost} photos`} couldn’t be kept on this phone.`;
      refreshPhoto();
    } catch (err) {
      message = err instanceof Error ? err.message : 'Couldn’t read that file.';
    }
    dialog.close();
    toast(message);
  });
}

// ---------- who is using this phone ----------

const nameDialog = $<HTMLDialogElement>('name-dialog');
/** What to do once a name has been given (the action that needed it). */
let afterName: (() => void) | null = null;

function askName(then: (() => void) | null = null): void {
  afterName = then;
  $<HTMLInputElement>('name-input').value = '';
  openModal(nameDialog);
}

/** Run an action that records who did it, asking for the name first if this phone has none yet. */
function withUser(action: () => void): void {
  if (settings.user) action();
  else askName(action);
}

function bindNameDialog(): void {
  const input = $<HTMLInputElement>('name-input');
  input.addEventListener('input', () => input.setCustomValidity(''));
  $('name-form').addEventListener('submit', (e) => {
    const name = cleanUser(input.value);
    if (!name) {
      e.preventDefault();
      input.setCustomValidity('Enter your name.');
      input.reportValidity();
      return;
    }
    settings = { ...settings, user: name };
    saveSettings(settings);
    engine.localChanged();
  });
  nameDialog.addEventListener('close', () => {
    nameDialog.returnValue = '';
    const then = afterName;
    afterName = null;
    if (settings.user) then?.();
  });
}

// ---------- sync between phones ----------

/** Passes worth sending: everything that hasn't expired. */
function activePasses(): Pass[] {
  const today = localDay(new Date());
  return passes.filter((p) => expiry(p, today).state !== 'expired');
}

const appUrl = () => `${location.origin}${location.pathname}`;

function mergeSummary(added: string[], updated: string[], sender: string): string {
  if (!added.length && !updated.length) return sender ? `Already up to date with ${sender}’s phone.` : 'Already up to date.';
  const parts = [added.length ? `Added ${nameList(added)}` : '', updated.length ? `${added.length ? 'updated' : 'Updated'} ${nameList(updated)}` : ''];
  return `${parts.filter(Boolean).join(', ')}${sender ? ` from ${sender}` : ''}.`;
}

/** Things that arrived while a dialog was open; each is dealt with once no dialog is. */
const waiting: (() => void)[] = [];

/** Run `action` now if no dialog is open, or else as soon as none is. */
function whenClear(action: () => void): void {
  if (dialogOpen()) waiting.push(action);
  else action();
}

let received: SyncData | null = null;

/** Offer the passes in a sync link (or a picture of a sync code) for merging into this phone. */
function receive(payload: string): void {
  if (dialogOpen()) {
    waiting.push(() => receive(payload));
    return;
  }
  let data: SyncData;
  try {
    data = decodeSync(payload, new Date(), newId);
  } catch (err) {
    toast(err instanceof Error ? err.message : 'Couldn’t read that code.');
    return;
  }
  const result = mergePasses(passes, data.passes);
  if (!result.added.length && !result.updated.length) {
    toast(mergeSummary([], [], data.sender));
    return;
  }
  received = data;
  const onlyUpdates = !result.added.length;
  const from = data.sender ? ` from ${data.sender}` : '';
  $('receive-title').textContent = onlyUpdates ? `Update passes${from}?` : `Add passes${from}?`;
  $('receive-dialog').querySelector<HTMLButtonElement>('button[value="accept"]')!.textContent = onlyUpdates ? 'Update' : 'Add';
  $('receive-list').replaceChildren(
    ...data.passes.map((inc) => {
      const mine = passes.find((p) => p.number === inc.number);
      const merged = mine ? mergePass(mine, inc) : { pass: inc, changed: true };
      const left = remainingOf(merged.pass);
      const note = !mine
        ? 'new on this phone'
        : !merged.changed
          ? 'already up to date'
          : left !== remainingOf(mine)
            ? `this phone has ${remainingOf(mine)}`
            : 'history updated';
      const count = isCounted(merged.pass) ? `${countText(merged.pass.kind, left)} left · ` : '';
      return h('li', {}, h('strong', { text: merged.pass.name }), h('span', { text: `${count}${note}` }));
    }),
  );
  openModal($<HTMLDialogElement>('receive-dialog'));
}

/** A link of the form <app>#sync=<payload> was opened: take the payload out of the address and offer it. */
function takeSyncHash(): boolean {
  if (!location.hash.startsWith(SYNC_HASH)) return false;
  const payload = location.hash.slice(SYNC_HASH.length);
  history.replaceState(null, '', `${location.pathname}${location.search}#/`);
  receive(payload);
  return true;
}

/**
 * A family invitation or recovery link was opened (<app>#join=… or #recover=…). The link holds the
 * family's key, so it comes out of the address bar and this history entry before anything else.
 * Nothing is used up until the person agrees to join.
 */
function takeFamilyHash(): boolean {
  if (!/^#(join|recover)=/.test(location.hash)) return false;
  const text = location.hash;
  history.replaceState(null, '', `${location.pathname}${location.search}`);
  if (!family?.offer(text, true)) toast('That isn’t a family link.');
  return true;
}

/** Close every open dialog, the innermost first. */
function closeDialogs(): void {
  for (const open of [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].reverse()) open.close();
}

/** Start the camera scanner. Set up in bindSync. */
let openScanner: () => void = () => undefined;

function bindSync(): void {
  const dialog = $<HTMLDialogElement>('sync-dialog');
  const status = $('sync-status');
  let chunks: string[] = [];
  let page = 0;
  const setStatus = (text: string, state = '') => {
    status.hidden = !text;
    status.textContent = text;
    status.className = `import-status ${state}`;
  };

  const show = () => {
    const has = chunks.length > 0;
    $('sync-send').hidden = !has;
    $('sync-none').hidden = has;
    $('sync-link').hidden = !has;
    if (!has) return;
    $('sync-qr').innerHTML = qrSvg(syncUrl(appUrl(), chunks[page]), 'L'); // generated from module coordinates only
    $('sync-pager').hidden = chunks.length < 2;
    $('sync-page').textContent = `Code ${page + 1} of ${chunks.length}`;
    $<HTMLButtonElement>('sync-prev').disabled = page === 0;
    $<HTMLButtonElement>('sync-next').disabled = page === chunks.length - 1;
  };

  $('sync-open').addEventListener('click', () => {
    const active = activePasses();
    chunks = active.length ? syncChunks(active, settings.user) : [];
    page = 0;
    const many = chunks.length > 1 ? ` It takes ${chunks.length} codes: scan them one after the other.` : '';
    // A picture is far too big for a code. Within a family it travels by itself.
    const photos = active.some((p) => p.photo) ? ' Photos aren’t in the code; a family shares those.' : '';
    $('sync-what').textContent = `Show this code to the other phone to give it ${nameList(active.map((p) => p.name))}, with the ride history.${many}${photos}`;
    setStatus('');
    show();
    openModal(dialog);
  });
  $('sync-prev').addEventListener('click', () => {
    page = Math.max(0, page - 1);
    show();
  });
  $('sync-next').addEventListener('click', () => {
    page = Math.min(chunks.length - 1, page + 1);
    show();
  });

  $('sync-link').addEventListener('click', async () => {
    const url = syncUrl(appUrl(), encodeSync(activePasses(), settings.user));
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: 'Ferry passes', text: 'Open this on your phone to get our ferry passes.', url });
        return;
      } catch (err) {
        if ((err as DOMException).name === 'AbortError') return;
        /* sharing isn't available after all: copy instead */
      }
    }
    setStatus((await copyText(url)) ? 'Link copied. Paste it into a message to the other person.' : 'Couldn’t copy the link.', 'ok');
  });

  // ----- scanning the other phone's code -----
  const scanDialog = $<HTMLDialogElement>('scan-dialog');
  const scanStatus = $('scan-status');
  const setScanStatus = (text: string, state = '') => {
    scanStatus.textContent = text;
    scanStatus.className = `import-status ${state}`;
  };
  let seen = new Set<number>();
  let added: string[] = [];
  let updated: string[] = [];

  // The one scanner reads whatever it is shown: a sync code, a family invitation, or a pass.
  const onCode = (text: string) => {
    if (parseFamilyLink(text)) {
      // An invitation or recovery code: ask before joining.
      scanDialog.close();
      dialog.close();
      family?.offer(text);
      return;
    }
    const payload = extractPayload(text);
    if (!payload) {
      if (/^\d{16,30}$/.test(text.trim())) {
        // The camera is on a pass itself, not a sync code: start adding it.
        closeDialogs();
        openPassDialog(null);
        fNumber.value = text.trim();
        validateNumber();
        setImportStatus('Read the pass number from the QR code. Fill in the rest.', 'ok');
        return;
      }
      setScanStatus('That isn’t a Family Passes code.', 'warn');
      return;
    }
    let data: SyncData;
    try {
      data = decodeSync(payload, new Date(), newId);
    } catch (err) {
      setScanStatus(err instanceof Error ? err.message : 'Couldn’t read that code.', 'warn');
      return;
    }
    const result = mergePasses(passes, data.passes);
    if ((result.added.length || result.updated.length) && !commit(result.passes)) {
      setScanStatus('Couldn’t save: this browser’s storage is full or blocked.', 'warn');
      return;
    }
    added.push(...result.added);
    updated.push(...result.updated.filter((n) => !added.includes(n)));
    seen.add(data.index);
    if (seen.size < data.count) {
      setScanStatus(`Code ${data.index} of ${data.count} read. Show the next code.`, 'ok');
      return;
    }
    closeDialogs();
    toast(mergeSummary(added, updated, data.sender));
    showPasses();
  };

  const scanner = new CameraScanner($<HTMLVideoElement>('scan-video'), onCode);
  const scan = async () => {
    seen = new Set();
    added = [];
    updated = [];
    setScanStatus('Starting the camera…', 'busy');
    openModal(scanDialog);
    try {
      await scanner.start();
      if (!scanDialog.open) scanner.stop();
      // Unless the first frame already produced a result.
      else if (scanStatus.classList.contains('busy')) setScanStatus('Point the camera at the code on the other phone.');
    } catch (err) {
      setScanStatus(cameraErrorMessage(err), 'warn');
    }
  };
  openScanner = () => void scan();
  $('sync-scan').addEventListener('click', openScanner);
  $('scan-close').addEventListener('click', () => scanDialog.close());
  scanDialog.addEventListener('close', () => scanner.stop());

  // ----- a link or picture of a code -----
  const receiveDialog = $<HTMLDialogElement>('receive-dialog');
  receiveDialog.addEventListener('close', () => {
    const accept = receiveDialog.returnValue === 'accept';
    receiveDialog.returnValue = '';
    const data = received;
    received = null;
    if (!accept || !data) return;
    const result = mergePasses(passes, data.passes);
    if (!commit(result.passes)) return;
    toast(mergeSummary(result.added, result.updated, data.sender));
    showPasses();
  });

  // Dialog close events don't bubble, hence the capture. Whatever had to wait gets its turn now.
  document.addEventListener(
    'close',
    () =>
      queueMicrotask(() => {
        while (waiting.length && !dialogOpen()) waiting.shift()!();
      }),
    true,
  );
}

// ---------- PWA ----------

function setupPwa(): void {
  const updateSW = registerSW({
    onNeedRefresh() {
      toast('A new version is available.', { action: 'Reload', onAction: () => void updateSW(true), duration: Infinity });
    },
    onOfflineReady() {
      toast('Ready to work offline.');
    },
  });

  let deferred: (Event & { prompt(): Promise<void> }) | null = null;
  const row = $('install-row');
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as Event & { prompt(): Promise<void> };
    row.hidden = false;
  });
  $('install-btn').addEventListener('click', async () => {
    row.hidden = true;
    await deferred?.prompt();
    deferred = null;
  });
  window.addEventListener('appinstalled', () => (row.hidden = true));

  const status = $('offline-status');
  const sync = () => (status.textContent = navigator.onLine ? '' : 'Offline. Your passes still work.');
  window.addEventListener('online', sync);
  window.addEventListener('offline', sync);
  sync();
}

/** Light dismiss for dialogs marked closedby="any", in browsers without that attribute. */
function polyfillLightDismiss(): void {
  if ('closedBy' in HTMLDialogElement.prototype) return;
  const outside = (e: PointerEvent, dialog: HTMLDialogElement) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  for (const dialog of document.querySelectorAll<HTMLDialogElement>('dialog[closedby="any"]')) {
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => (pressedOutside = outside(e, dialog)));
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e, dialog)) dialog.close();
    });
  }
}

// ---------- init ----------

$('app-version').textContent = `v${__APP_VERSION__}`;
$('app-version').title = `Family Passes version ${__APP_VERSION__}`;

// First, so that with a PIN set the app is locked before anything below draws, asks or offers
// anything, and so that on coming back into view it locks before anything is drawn again.
const pinLock = initLockUi({
  engine: () => engine,
  render,
  // No engine is the latest any more: whatever one is in the middle of, it saves and sends nothing (see startEngine).
  silence: () => void engineCount++,
  appUrl: familyAppUrl,
});
const historyUi = initHistoryUi({
  passes: () => passes,
  user: () => settings.user,
  engine: () => engine,
  family: () => family,
  passHref: (id) => passHref({ id }),
});
bindPassView();
bindPhotoView();
bindPassDialog();
bindSettings();
bindNameDialog();
bindSync();
family = initFamilyUi({
  engine: () => engine,
  appUrl: familyAppUrl,
  withUser,
  whenClear,
  scan: () => openScanner(),
  receiveSync: receive,
  showing: () => shownPage === 'family',
  go: () => go(FAMILY_HASH),
  // The History page lists the family's phones too.
  onChange: () => {
    if (shownPage === 'history' && !pinLock.locked()) historyUi.render();
  },
  watchingPhones: () => shownPage === 'family' || shownPage === 'history',
});
polyfillLightDismiss();
window.addEventListener('hashchange', () => {
  // The Undo beside "Use" is for the page that was showing.
  lastChange = null;
  // Either leaves the address on the list.
  if (!takeSyncHash()) takeFamilyHash();
  render();
});
document.addEventListener('visibilitychange', () => {
  // The day may have changed while the app was in the background; expiry text depends on it.
  if (document.visibilityState === 'visible') render();
  else void syncWakeLock();
});
// Another tab or window changed the passes, the settings or the family's state. All of it lives in
// storage, so this tab takes it from there again. (`key` is null when storage was cleared.)
window.addEventListener('storage', (e) => adoptStorage(e.key === null || e.key === FAMILY_STORAGE_KEY));
// A page brought back from the back/forward cache heard nothing while it was away.
window.addEventListener('pageshow', (e) => {
  if (!e.persisted) return;
  adoptStorage(true);
  void family?.sync();
});
setupPwa();
render();
schedulePrune();
// Straight away, unless the app is locked: then once the PIN has been given. A link the app was
// opened with waits the same way (its text is out of the address at once, as ever).
whenClear(() => {
  if (!settings.user) askName();
});
if (!takeSyncHash()) takeFamilyHash();
