import { registerSW } from 'virtual:pwa-register';
import './style.css';
import { readText } from './ocr';
import { parsePassText, type ParsedPass } from './parsepass';
import {
  createPass,
  DEFAULT_RIDES,
  defaultName,
  editPass,
  expiry,
  expiryText,
  formatNumber,
  KIND_LABEL,
  localDay,
  normalizeNumber,
  rides,
  setRemaining,
  sortPasses,
  undoLast,
  useRides,
  type LogEntry,
  type Pass,
  type PassFields,
  type PassKind,
} from './passes';
import { qrSvg } from './qr';
import { decodeImage } from './scan';
import {
  cleanUrl,
  DEFAULT_WSF_URL,
  exportFile,
  loadPasses,
  loadSettings,
  mergePasses,
  parseExport,
  savePasses,
  saveSettings,
} from './store';

// ---------- helpers ----------

function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

type Attrs = Record<string, string | boolean | undefined>;

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k === 'text') el.textContent = String(v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children);
  return el;
}

const ICONS: Record<PassKind, string> = {
  vehicle:
    '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 16v-3.2a2 2 0 0 1 .3-1L6.6 7.6A2 2 0 0 1 8.3 6.6h7.4a2 2 0 0 1 1.7 1l2.3 4.2a2 2 0 0 1 .3 1V16"/><path d="M3 16h18v2.2H3z"/><path d="M5 12.2h14"/><circle cx="7.4" cy="18.6" r="1.6"/><circle cx="16.6" cy="18.6" r="1.6"/></svg>',
  passenger:
    '<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="7" r="3.4"/><path d="M5 20.5a7 7 0 0 1 14 0"/></svg>',
};

function icon(kind: PassKind): HTMLElement {
  const el = h('span', { class: `kind-icon ${kind}` });
  el.innerHTML = ICONS[kind]; // static markup above
  return el;
}

function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function newId(): string {
  return crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// ---------- notifications ----------

const toastEl = $('toast');
const hasPopover = typeof toastEl.showPopover === 'function';
if (!hasPopover) toastEl.removeAttribute('popover');
let toastTimer = 0;

function hideToast(): void {
  clearTimeout(toastTimer);
  if (hasPopover) {
    if (toastEl.matches(':popover-open')) toastEl.hidePopover();
  } else {
    toastEl.classList.remove('open');
  }
}

function announce(message: string): void {
  const doc = document as Document & { ariaNotify?: (text: string) => void };
  if (typeof doc.ariaNotify === 'function') doc.ariaNotify(message);
  else $('announcer').textContent = message;
}

/**
 * A short status message. Everything a toast says is also visible in the page (the ride count and
 * the history list), and its action is a shortcut for a control that is always there.
 */
function toast(message: string, opts: { action?: string; onAction?: () => void; duration?: number } = {}): void {
  hideToast();
  $('toast-text').textContent = message;
  const action = $<HTMLButtonElement>('toast-action');
  action.hidden = !(opts.action && opts.onAction);
  action.textContent = opts.action ?? '';
  action.onclick = () => {
    hideToast();
    opts.onAction?.();
  };
  if (hasPopover) toastEl.showPopover();
  else toastEl.classList.add('open');
  announce(opts.action ? `${message} Actions available.` : message);
  const duration = opts.duration ?? (opts.action ? 8000 : 4000);
  if (duration === Infinity) return;
  const expire = () => {
    // Don't pull a toast out from under someone who has moved focus onto its buttons.
    if (toastEl.contains(document.activeElement)) toastTimer = window.setTimeout(expire, 2000);
    else hideToast();
  };
  toastTimer = window.setTimeout(expire, duration);
}

$('toast-close').addEventListener('click', hideToast);

/** Toasts sit under a modal dialog where they can't be reached, so one is never left behind it. */
function openModal(dialog: HTMLDialogElement): void {
  hideToast();
  dialog.returnValue = '';
  dialog.showModal();
}

// ---------- state ----------

let passes: Pass[] = sortPasses(loadPasses());
let settings = loadSettings();
/** Riders selected on the pass view (passenger passes). */
let riders = 1;

function commit(next: Pass[]): boolean {
  const sorted = sortPasses(next);
  if (!savePasses(sorted)) {
    toast('Couldn’t save: this browser’s storage is full or blocked.');
    return false;
  }
  passes = sorted;
  render();
  return true;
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

const passHref = (p: Pass) => `#/pass/${encodeURIComponent(p.id)}`;

function go(hash: string): void {
  if (location.hash === hash || (hash === '#/' && !routeId())) render();
  else location.hash = hash;
}

let shownId: string | null = null;

function render(): void {
  const p = currentPass();
  if (p?.id !== shownId) riders = 1;
  shownId = p?.id ?? null;
  $('view-home').hidden = !!p;
  $('view-pass').hidden = !p;
  $('back').hidden = !p;
  $('add-open').hidden = !!p;
  document.title = p ? `${p.name} · Ferry Passes` : 'WSF Pass Manager';
  if (p) renderPass(p);
  else renderHome();
  void syncWakeLock();
}

// ---------- home ----------

function statusChip(p: Pass, today: string): HTMLElement | null {
  const e = expiry(p, today);
  if (e.state === 'expired') return h('span', { class: 'chip bad', text: 'Expired' });
  if (p.remaining === 0) return h('span', { class: 'chip bad', text: 'No rides left' });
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

function renderHome(): void {
  const today = localDay(new Date());
  const list = $('pass-list');
  list.replaceChildren(
    ...passes.map((p) => {
      const chip = statusChip(p, today);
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
          h(
            'span',
            { class: 'pass-card-count' },
            h('strong', { text: String(p.remaining) }),
            h('span', { text: p.remaining === 1 ? 'ride left' : 'rides left' }),
          ),
        ),
      );
    }),
  );
  $('empty').hidden = passes.length > 0;
  $<HTMLAnchorElement>('buy-link').href = settings.wsfUrl;
}

// ---------- pass view ----------

function logText(e: LogEntry): string {
  return e.type === 'use' ? `Used ${rides(e.count)}` : `Count corrected from ${e.from} to ${e.to}`;
}

function renderPass(p: Pass): void {
  const today = localDay(new Date());

  const nav = $('pass-switch');
  nav.hidden = passes.length < 2;
  nav.replaceChildren(
    ...passes.map((x) =>
      h(
        'a',
        { href: passHref(x), 'aria-current': x.id === p.id ? 'page' : undefined },
        icon(x.kind),
        h('span', { class: 'switch-name', text: x.name }),
        h('span', { class: 'switch-count', text: String(x.remaining) }),
      ),
    ),
  );

  const qr = $('qr');
  if (qr.dataset.number !== p.number) {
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
  $('remaining').textContent = rides(p.remaining);
  $('remaining-of').textContent = `left of ${p.total}`;

  const e = expiry(p, today);
  const exp = $('expiry');
  exp.textContent = expiryLine(p, today);
  exp.className = `expiry ${e.state}`;

  const notice = $('notice');
  const message =
    e.state === 'expired'
      ? 'This pass has expired. The terminal will probably reject it.'
      : p.remaining === 0
        ? 'No rides left on this pass. Reload it or buy a new one at WSF.'
        : e.state === 'soon'
          ? `${expiryText(e.days!)}. Unused rides are lost after that.`
          : '';
  notice.hidden = !message;
  notice.textContent = message;
  notice.className = `notice ${e.state === 'expired' || p.remaining === 0 ? 'bad' : 'warn'}`;

  riders = Math.max(1, Math.min(riders, Math.max(1, p.remaining)));
  $('stepper').hidden = p.kind !== 'passenger';
  $('count').textContent = String(riders);
  $<HTMLButtonElement>('count-down').disabled = riders <= 1;
  $<HTMLButtonElement>('count-up').disabled = riders >= p.remaining;
  const use = $<HTMLButtonElement>('use');
  const n = p.kind === 'passenger' ? riders : 1;
  use.textContent = `Use ${rides(n)}`;
  use.disabled = p.remaining === 0;

  const log = $('log');
  log.replaceChildren(
    ...[...p.log]
      .reverse()
      .map((entry) => h('li', {}, h('span', { text: logText(entry) }), h('time', { datetime: entry.at, text: formatWhen(entry.at) }))),
  );
  $('log-empty').hidden = p.log.length > 0;
  log.hidden = p.log.length === 0;
  $<HTMLButtonElement>('undo').disabled = p.log.length === 0;
}

function undo(): void {
  const p = currentPass();
  const reverted = p && undoLast(p, new Date());
  if (reverted && replacePass(reverted)) toast(`Undone. ${rides(reverted.remaining)} left.`);
}

function bindPassView(): void {
  $('count-down').addEventListener('click', () => {
    riders--;
    render();
  });
  $('count-up').addEventListener('click', () => {
    riders++;
    render();
  });
  $('use').addEventListener('click', () => {
    const p = currentPass();
    if (!p) return;
    const used = useRides(p, p.kind === 'passenger' ? riders : 1, new Date());
    if (used === p) return;
    const count = p.remaining - used.remaining;
    riders = 1;
    if (replacePass(used)) toast(`Used ${rides(count)}. ${used.remaining} left.`, { action: 'Undo', onAction: undo });
  });
  $('undo').addEventListener('click', undo);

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
    input.value = String(p.remaining);
    openModal(dialog);
    input.select();
  });
  $('count-cancel').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    const value = dialog.returnValue;
    dialog.returnValue = '';
    const p = currentPass();
    if (value !== 'save' || !p || input.value === '') return;
    const next = setRemaining(p, Number(input.value), new Date());
    if (next !== p && replacePass(next)) toast(`Count set to ${rides(next.remaining)} left.`, { action: 'Undo', onAction: undo });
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
  const want = !!currentPass() && document.visibilityState === 'visible';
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

/** The pass being edited, or null when adding. */
let editing: Pass | null = null;
/** In the add form, counts follow the type's default until the rider changes them. */
let totalTouched = false;
let remainingTouched = false;
let formSnapshot = '';
let importRun = 0;

function getKind(): PassKind {
  return document.querySelector<HTMLInputElement>('input[name="kind"]:checked')?.value === 'vehicle' ? 'vehicle' : 'passenger';
}

function setKind(kind: PassKind): void {
  document.querySelector<HTMLInputElement>(`input[name="kind"][value="${kind}"]`)!.checked = true;
}

function formState(): string {
  return JSON.stringify([fNumber.value, getKind(), fName.value, fTotal.value, fRemaining.value, fExpires.value, fOrder.value]);
}

function applyKindDefaults(): void {
  if (editing) return;
  if (!totalTouched) fTotal.value = String(DEFAULT_RIDES[getKind()]);
  if (!remainingTouched) fRemaining.value = fTotal.value;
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
  showDiscardPrompt(false);
  fNumber.setCustomValidity('');
  if (p) {
    fNumber.value = p.number;
    setKind(p.kind);
    fName.value = p.name;
    fTotal.value = String(p.total);
    fRemaining.value = String(p.remaining);
    fExpires.value = p.expires ?? '';
    fOrder.value = p.order;
  } else {
    fNumber.value = fName.value = fExpires.value = fOrder.value = '';
    // The usual set is one vehicle pass and one passenger pass, so offer whichever is missing.
    setKind(passes.some((x) => x.kind === 'vehicle') && !passes.some((x) => x.kind === 'passenger') ? 'passenger' : 'vehicle');
    applyKindDefaults();
  }
  formSnapshot = formState();
  openModal(passDialog);
}

function validateNumber(): boolean {
  const number = normalizeNumber(fNumber.value);
  const clash = passes.find((x) => x.number === number && x.id !== editing?.id);
  fNumber.setCustomValidity(
    !number ? 'Enter the pass number, or read it from an image.' : clash ? `This pass is already saved as “${clash.name}”.` : '',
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

function imageFrom(data: DataTransfer | null): File | null {
  for (const item of data?.items ?? []) {
    if (item.kind === 'file' && item.type.startsWith('image/')) return item.getAsFile();
  }
  return null;
}

function bindPassDialog(): void {
  $('add-open').addEventListener('click', () => openPassDialog(null));
  $('empty-add').addEventListener('click', () => openPassDialog(null));

  const file = $<HTMLInputElement>('image-file');
  $('image-btn').addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    const f = file.files?.[0];
    file.value = '';
    if (f) void importImage(f);
  });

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
  fRemaining.addEventListener('input', () => (remainingTouched = true));
  fNumber.addEventListener('input', validateNumber);

  $('pass-form').addEventListener('submit', (e) => {
    e.preventDefault(); // the dialog is closed below, only once the pass is stored
    if (!validateNumber()) {
      fNumber.reportValidity();
      return;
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
    };
    const now = new Date();
    if (editing) {
      const next = editPass(editing, fields, now);
      if (!replacePass(next)) return;
      passDialog.close();
      toast('Changes saved.');
    } else {
      const p = createPass(fields, now, newId());
      if (!commit([...passes, p])) return;
      passDialog.close();
      go(passHref(p));
      toast('Pass saved. It’s ready to show at the terminal.');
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
    editing = null;
  });

  const del = $<HTMLDialogElement>('delete-dialog');
  $('pass-delete').addEventListener('click', () => {
    if (!editing) return;
    $('delete-name').textContent = editing.name;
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
  $('settings-open').addEventListener('click', () => {
    url.value = settings.wsfUrl;
    openModal(dialog);
  });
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
    render();
  });

  $('export').addEventListener('click', () => {
    const now = new Date();
    const json = JSON.stringify(exportFile(passes, settings, now), null, 2);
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
      const r = mergePasses(passes, parseExport(await f.text()));
      if (r.added + r.updated === 0) {
        message = r.unchanged ? 'Nothing new in that backup.' : 'That backup has no passes in it.';
      } else {
        if (!commit(r.passes)) return;
        const parts = [r.added && `${r.added} added`, r.updated && `${r.updated} updated`].filter(Boolean);
        message = `Backup restored: ${parts.join(', ')}.`;
      }
    } catch (err) {
      message = err instanceof Error ? err.message : 'Couldn’t read that file.';
    }
    dialog.close();
    toast(message);
  });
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
$('app-version').title = `WSF Pass Manager version ${__APP_VERSION__}`;

bindPassView();
bindPassDialog();
bindSettings();
polyfillLightDismiss();
window.addEventListener('hashchange', render);
document.addEventListener('visibilitychange', () => {
  // The day may have changed while the app was in the background; expiry text depends on it.
  if (document.visibilityState === 'visible') render();
  else void syncWakeLock();
});
// Another tab or window changed the passes.
window.addEventListener('storage', () => {
  passes = sortPasses(loadPasses());
  settings = loadSettings();
  render();
});
setupPwa();
render();
