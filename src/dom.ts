// Small DOM helpers shared by the app's views: element lookup and creation, the toast, opening
// modal dialogs and copying text.

export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

export type Attrs = Record<string, string | boolean | undefined>;

export function h<K extends keyof HTMLElementTagNameMap>(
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

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// ---------- notifications ----------

const toastEl = $('toast');
const toastHome = toastEl.parentElement!;
const hasPopover = typeof toastEl.showPopover === 'function';
if (!hasPopover) toastEl.removeAttribute('popover');
let toastTimer = 0;
/** Whether the toast on screen is about the page it was raised on, and so leaves with it. */
let toastOfPage = false;

/**
 * The modal dialog on top, if one is open. The PIN lock's screen (lockui.ts) doesn't count: nothing
 * of the app is shown in it, so a toast raised while the app is locked waits behind it, undrawn.
 */
const topModal = (): HTMLDialogElement | undefined =>
  [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].filter((d) => d.matches(':modal') && d.id !== 'lock-dialog').at(-1);

/**
 * Everything outside an open modal dialog is inert, a toast drawn above it included: a tap on it
 * would go through to the backdrop and could close the dialog. So while a dialog is open the toast
 * lives inside it, where its buttons work.
 */
function placeToast(): void {
  const parent = topModal() ?? toastHome;
  if (toastEl.parentElement !== parent) parent.append(toastEl);
}

export function hideToast(): void {
  clearTimeout(toastTimer);
  toastOfPage = false;
  if (hasPopover) {
    if (toastEl.matches(':popover-open')) toastEl.hidePopover();
  } else {
    toastEl.classList.remove('open');
  }
}

/**
 * Say `message` to screen readers without moving focus. Where the browser can't announce directly,
 * the text goes into a live region: the page's, or one inside the open modal dialog, because
 * everything outside a modal is inert and a live region there stays silent.
 */
export function announce(message: string): void {
  // Behind the PIN lock (lockui.ts) nothing of the app is read out, as nothing of it is shown.
  if (document.documentElement.classList.contains('locked')) return;
  const doc = document as Document & { ariaNotify?: (text: string) => void };
  if (typeof doc.ariaNotify === 'function') {
    doc.ariaNotify(message);
    return;
  }
  const modal = topModal();
  if (!modal) {
    $('announcer').textContent = message;
    return;
  }
  let region = modal.querySelector<HTMLElement>(':scope > .dialog-announcer');
  if (!region) {
    region = h('div', { class: 'visually-hidden dialog-announcer', 'aria-live': 'polite' });
    modal.append(region);
  }
  // A region is announced when its text changes after it is in the page, hence the short wait.
  const target = region;
  setTimeout(() => (target.textContent = message), 50);
}

/**
 * A short status message. Everything a toast says is also visible in the page (the ride count and
 * the history list), and its action is a shortcut for a control that is always there.
 */
export function toast(message: string, opts: { action?: string; onAction?: () => void; duration?: number } = {}): void {
  hideToast();
  $('toast-text').textContent = message;
  const action = $<HTMLButtonElement>('toast-action');
  action.hidden = !(opts.action && opts.onAction);
  action.textContent = opts.action ?? '';
  action.onclick = () => {
    hideToast();
    opts.onAction?.();
  };
  placeToast();
  if (hasPopover) toastEl.showPopover();
  else toastEl.classList.add('open');
  announce(opts.action ? `${message} Actions available.` : message);
  const duration = opts.duration ?? (opts.action ? 8000 : 4000);
  if (duration === Infinity) return;
  // An action is about what was on screen when it was offered (Undo, for the pass just used), so
  // it isn't left showing over another page. A plain message may be said on the way to a new page.
  toastOfPage = !!opts.action;
  const expire = () => {
    // Don't pull a toast out from under someone who has moved focus onto its buttons.
    if (toastEl.contains(document.activeElement)) toastTimer = window.setTimeout(expire, 2000);
    else hideToast();
  };
  toastTimer = window.setTimeout(expire, duration);
}

$('toast-close').addEventListener('click', hideToast);
window.addEventListener('hashchange', () => {
  if (toastOfPage) hideToast();
});

/** A toast outside a modal dialog can't be reached while it is open, so one is never left behind it. */
export function openModal(dialog: HTMLDialogElement): void {
  hideToast();
  dialog.returnValue = '';
  dialog.showModal();
}

/** Whether any dialog is open. */
export const dialogOpen = (): boolean => !!document.querySelector('dialog[open]');
