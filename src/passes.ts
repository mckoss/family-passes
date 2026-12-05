// The pass model and the rules for counting rides. Pure functions: nothing here touches storage
// or the DOM, and "now" is always passed in.
//
// A pass's ride count is not stored. It is worked out from the pass's events (rides used, counts
// corrected), so that two phones which each recorded rides on the same pass can merge their
// histories and arrive at the same count.

export type PassKind = 'vehicle' | 'passenger';

/** Rides on a new WSF multi-ride pass. */
export const DEFAULT_RIDES: Record<PassKind, number> = { vehicle: 20, passenger: 10 };

export const KIND_LABEL: Record<PassKind, string> = { vehicle: 'Vehicle', passenger: 'Passenger' };

export interface RideEvent {
  /** When, in ms since the epoch, on a whole second. With `by`, this identifies the event. */
  at: number;
  /** Who recorded it (the name set on that phone). Empty for a summary of untransferred history. */
  by: string;
  /** 'use': `n` rides were used. 'set': the count was set to `n` rides left. */
  type: 'use' | 'set';
  n: number;
  /** Taken back with Undo. Kept, so the undo reaches other phones too. */
  undone?: true;
}

export interface Pass {
  id: string;
  kind: PassKind;
  name: string;
  /** Exactly what the pass's QR code contains. */
  number: string;
  /** Rides the pass was sold with. */
  total: number;
  /** Last valid day, as YYYY-MM-DD, or null if unknown. */
  expires: string | null;
  /** WSF order number, if known. */
  order: string;
  /** In time order. */
  events: RideEvent[];
  /** When this phone first got the pass (ms). */
  createdAt: number;
  /** When the details above were last edited, on any phone (ms). */
  editedAt: number;
  /** The name of the person who added the pass, if known. */
  addedBy?: string;
}

/** What the add/edit form collects. `remaining` becomes a 'set' event when it differs. */
export interface PassFields {
  kind: PassKind;
  name: string;
  number: string;
  total: number;
  remaining: number;
  expires: string | null;
  order: string;
}

/** A pass number as typed or pasted: all white space removed. Nothing else is changed. */
export function normalizeNumber(s: string): string {
  return s.replace(/\s+/g, '');
}

/** Digits in groups of four, easier to compare against the WSF site by eye. */
export function formatNumber(n: string): string {
  return /^\d+$/.test(n) ? n.replace(/(\d{4})(?=\d)/g, '$1 ') : n;
}

export function defaultName(kind: PassKind): string {
  return kind === 'vehicle' ? 'Vehicle pass' : 'Passenger pass';
}

export function clampCount(n: number, lo = 0, hi = 999): number {
  return Math.min(hi, Math.max(lo, Math.round(Number.isFinite(n) ? n : lo)));
}

// ---------- the ride count ----------

export const eventKey = (e: Pick<RideEvent, 'at' | 'by'>): string => `${e.at}|${e.by}`;

/**
 * Time order. At the same moment, a summary of earlier history (no name) comes after the events it
 * summarizes, and otherwise names decide, so every phone puts the same events in the same order.
 */
export function compareEvents(a: RideEvent, b: RideEvent): number {
  return a.at - b.at || Number(!a.by) - Number(!b.by) || (a.by < b.by ? -1 : a.by > b.by ? 1 : 0);
}

function sortEvents(events: RideEvent[]): RideEvent[] {
  return [...events].sort(compareEvents);
}

export interface Step {
  event: RideEvent;
  /** Rides left before and after this event. Equal for an undone event. */
  before: number;
  after: number;
}

/** The pass's events in time order, with the count before and after each. */
export function history(p: Pick<Pass, 'total' | 'events'>): Step[] {
  let left = p.total;
  return sortEvents(p.events).map((event) => {
    const before = left;
    if (!event.undone) left = event.type === 'use' ? Math.max(0, left - event.n) : event.n;
    return { event, before, after: left };
  });
}

export function remainingOf(p: Pick<Pass, 'total' | 'events'>): number {
  return history(p).at(-1)?.after ?? p.total;
}

function addEvent(p: Pass, type: RideEvent['type'], n: number, now: Date, by: string): Pass {
  // Whole seconds keep sync codes short. Bump past any event already at this second, so two quick
  // taps stay two events, in the order they were made.
  let at = Math.floor(now.getTime() / 1000) * 1000;
  while (p.events.some((e) => e.at === at)) at += 1000;
  return { ...p, events: sortEvents([...p.events, { at, by, type, n }]) };
}

function cleanFields(f: PassFields): Omit<PassFields, 'remaining'> {
  return {
    kind: f.kind,
    name: f.name.trim() || defaultName(f.kind),
    number: normalizeNumber(f.number),
    total: clampCount(f.total, 1),
    expires: f.expires && isIsoDate(f.expires) ? f.expires : null,
    order: f.order.trim(),
  };
}

export function createPass(fields: PassFields, now: Date, id: string, by: string): Pass {
  const p: Pass = { id, ...cleanFields(fields), events: [], createdAt: now.getTime(), editedAt: now.getTime(), ...(by ? { addedBy: by } : {}) };
  const left = clampCount(fields.remaining);
  return left === p.total ? p : addEvent(p, 'set', left, now, by);
}

/** Apply edited fields. A changed ride count is recorded as a correction, so it can be seen and undone. */
export function editPass(p: Pass, fields: PassFields, now: Date, by: string): Pass {
  const next: Pass = { ...p, ...cleanFields(fields), editedAt: now.getTime() };
  // Compared after the new total applies, so the pass always ends up with the count in the form.
  const left = clampCount(fields.remaining);
  return left === remainingOf(next) ? next : addEvent(next, 'set', left, now, by);
}

/** Use `count` rides. Never goes below zero; the recorded count is what was actually deducted. */
export function useRides(p: Pass, count: number, now: Date, by: string): Pass {
  const used = clampCount(count, 0, remainingOf(p));
  return used === 0 ? p : addEvent(p, 'use', used, now, by);
}

/** Correct the count by hand. */
export function setRemaining(p: Pass, remaining: number, now: Date, by: string): Pass {
  const to = clampCount(remaining);
  return to === remainingOf(p) ? p : addEvent(p, 'set', to, now, by);
}

/** Take back the most recent event that hasn't been taken back already. Null if there is none. */
export function undoLast(p: Pass): Pass | null {
  const events = sortEvents(p.events);
  const i = events.findLastIndex((e) => !e.undone);
  if (i < 0) return null;
  events[i] = { ...events[i], undone: true };
  return { ...p, events };
}

export function canUndo(p: Pass): boolean {
  return p.events.some((e) => !e.undone);
}

// ---------- merging two phones' copies ----------

/** When a pass was first added, and by whom. */
export type Origin = Pick<Pass, 'createdAt' | 'addedBy'>;

/**
 * The origin of a pass held as two copies: the earlier `createdAt`, with the name from that copy,
 * or from the other one if that copy has none.
 */
export function firstAdded(a: Origin, b: Origin): Required<Origin> {
  const [first, other] = b.createdAt < a.createdAt ? [b, a] : [a, b];
  let addedBy = first.addedBy || other.addedBy || '';
  // Added at the same moment under two names: every phone has to settle on the same one.
  if (a.createdAt === b.createdAt && a.addedBy && b.addedBy && b.addedBy < a.addedBy) addedBy = b.addedBy;
  return { createdAt: first.createdAt, addedBy };
}

/**
 * Merge another copy of the same pass into this one. Events are combined (an event undone on
 * either side stays undone), the details come from whichever copy was edited last, and the pass
 * counts as added when, and by whom, it was first added on either phone.
 */
export function mergePass(local: Pass, incoming: Pass): { pass: Pass; changed: boolean } {
  const byKey = new Map(local.events.map((e) => [eventKey(e), e]));
  let changed = false;
  for (const e of incoming.events) {
    const mine = byKey.get(eventKey(e));
    if (!mine) {
      byKey.set(eventKey(e), e);
      changed = true;
    } else if (e.undone && !mine.undone) {
      byKey.set(eventKey(e), { ...mine, undone: true });
      changed = true;
    }
  }
  let pass: Pass = changed ? { ...local, events: sortEvents([...byKey.values()]) } : local;
  if (incoming.editedAt > local.editedAt) {
    const { kind, name, total, expires, order, editedAt } = incoming;
    pass = { ...pass, kind, name, total, expires, order, editedAt };
    changed = true;
  }
  const { createdAt, addedBy } = firstAdded(local, incoming);
  if (createdAt !== local.createdAt || addedBy !== (local.addedBy ?? '')) {
    pass = { ...pass, createdAt, ...(addedBy ? { addedBy } : {}) };
    changed = true;
  }
  return { pass, changed };
}

export interface MergeResult {
  passes: Pass[];
  /** Names of passes that were new to this phone, and of those that gained something. */
  added: string[];
  updated: string[];
  unchanged: number;
}

/** Merge passes from a backup or another phone. A pass is the same pass if its number matches. */
export function mergePasses(current: Pass[], incoming: Pass[]): MergeResult {
  const passes = [...current];
  const ids = new Set(current.map((p) => p.id));
  const result: MergeResult = { passes, added: [], updated: [], unchanged: 0 };
  for (const inc of incoming) {
    const i = passes.findIndex((p) => p.number === inc.number);
    if (i < 0) {
      let id = inc.id;
      while (ids.has(id)) id += 'x';
      ids.add(id);
      passes.push({ ...inc, id });
      result.added.push(inc.name);
    } else {
      const { pass, changed } = mergePass(passes[i], inc);
      passes[i] = pass;
      if (changed) result.updated.push(pass.name);
      else result.unchanged++;
    }
  }
  return result;
}

// ---------- dates ----------

export function isIsoDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

/**
 * The day a pass was bought, as YYYY-MM-DD, read from its WSF order number: those start with the
 * purchase date, as in `20261023-12345678`. Null when the order number doesn't start with a date.
 */
export function purchaseDay(order: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})-/.exec(order);
  const day = m && `${m[1]}-${m[2]}-${m[3]}`;
  return day && isIsoDate(day) ? day : null;
}

/** A Date's calendar day in its local time zone, as YYYY-MM-DD. */
export function localDay(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function dayNumber(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
}

export type ExpiryState = 'unknown' | 'ok' | 'soon' | 'expired';

/** Days before the expiration date at which a pass is flagged. */
export const SOON_DAYS = 14;

/**
 * How close a pass is to expiring. `days` counts whole days until the expiration date: 0 means it
 * expires today (still valid), negative means it has expired.
 */
export function expiry(p: Pick<Pass, 'expires'>, today: string): { state: ExpiryState; days: number | null } {
  if (!p.expires) return { state: 'unknown', days: null };
  const days = dayNumber(p.expires) - dayNumber(today);
  return { state: days < 0 ? 'expired' : days <= SOON_DAYS ? 'soon' : 'ok', days };
}

/** "Expires in 12 days", "Expires today", "Expired 3 days ago". */
export function expiryText(days: number): string {
  if (days === 0) return 'Expires today';
  if (days === 1) return 'Expires tomorrow';
  if (days > 1) return `Expires in ${days} days`;
  return days === -1 ? 'Expired yesterday' : `Expired ${-days} days ago`;
}

export function rides(n: number): string {
  return `${n} ${n === 1 ? 'ride' : 'rides'}`;
}

/** Passes in the order they are listed: vehicle passes first, then by when they were added. */
export function sortPasses(passes: Pass[]): Pass[] {
  return [...passes].sort(
    (a, b) => Number(b.kind === 'vehicle') - Number(a.kind === 'vehicle') || a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1),
  );
}
