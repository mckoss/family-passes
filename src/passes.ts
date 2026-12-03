// The pass model and the rules for counting rides. Pure functions: nothing here touches storage
// or the DOM, and "now" is always passed in.

export type PassKind = 'vehicle' | 'passenger';

/** Rides on a new WSF multi-ride pass. */
export const DEFAULT_RIDES: Record<PassKind, number> = { vehicle: 20, passenger: 10 };

export const KIND_LABEL: Record<PassKind, string> = { vehicle: 'Vehicle', passenger: 'Passenger' };

export type LogEntry =
  /** Rides used at the terminal. */
  | { at: string; type: 'use'; count: number }
  /** The count was corrected by hand, for example after checking the WSF site. */
  | { at: string; type: 'set'; from: number; to: number };

export interface Pass {
  id: string;
  kind: PassKind;
  name: string;
  /** Exactly what the pass's QR code contains. */
  number: string;
  /** Rides the pass was sold with. */
  total: number;
  remaining: number;
  /** Last valid day, as YYYY-MM-DD, or null if unknown. */
  expires: string | null;
  /** WSF order number, if known. */
  order: string;
  /** Oldest first. */
  log: LogEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface PassFields {
  kind: PassKind;
  name: string;
  number: string;
  total: number;
  remaining: number;
  expires: string | null;
  order: string;
}

/** Entries kept per pass. A 20-ride pass needs far fewer; this only bounds runaway growth. */
export const LOG_LIMIT = 200;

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

function clampInt(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, Math.round(Number.isFinite(n) ? n : lo)));
}

function cleanFields(f: PassFields): PassFields {
  const total = clampInt(f.total, 1, 999);
  return {
    kind: f.kind,
    name: f.name.trim() || defaultName(f.kind),
    number: normalizeNumber(f.number),
    total,
    remaining: clampInt(f.remaining, 0, 999),
    expires: f.expires && isIsoDate(f.expires) ? f.expires : null,
    order: f.order.trim(),
  };
}

export function createPass(fields: PassFields, now: Date, id: string): Pass {
  const at = now.toISOString();
  return { id, ...cleanFields(fields), log: [], createdAt: at, updatedAt: at };
}

/** Apply edited fields. A changed ride count is logged, so it can be seen and undone. */
export function editPass(p: Pass, fields: PassFields, now: Date): Pass {
  const f = cleanFields(fields);
  const at = now.toISOString();
  const log: LogEntry[] =
    f.remaining === p.remaining ? p.log : [...p.log, { at, type: 'set', from: p.remaining, to: f.remaining }];
  return { ...p, ...f, log: log.slice(-LOG_LIMIT), updatedAt: at };
}

/** Use `count` rides. Never goes below zero; the logged count is what was actually deducted. */
export function useRides(p: Pass, count: number, now: Date): Pass {
  const used = clampInt(count, 0, p.remaining);
  if (used === 0) return p;
  const at = now.toISOString();
  const log: LogEntry[] = [...p.log, { at, type: 'use', count: used }];
  return { ...p, remaining: p.remaining - used, log: log.slice(-LOG_LIMIT), updatedAt: at };
}

/** Correct the count by hand. */
export function setRemaining(p: Pass, remaining: number, now: Date): Pass {
  const to = clampInt(remaining, 0, 999);
  if (to === p.remaining) return p;
  const at = now.toISOString();
  const log: LogEntry[] = [...p.log, { at, type: 'set', from: p.remaining, to }];
  return { ...p, remaining: to, log: log.slice(-LOG_LIMIT), updatedAt: at };
}

/** Take back the most recent log entry, restoring the count it changed. Null if there is none. */
export function undoLast(p: Pass, now: Date): Pass | null {
  const last = p.log.at(-1);
  if (!last) return null;
  const remaining = last.type === 'use' ? p.remaining + last.count : last.from;
  return { ...p, remaining, log: p.log.slice(0, -1), updatedAt: now.toISOString() };
}

// ---------- dates ----------

export function isIsoDate(s: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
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
    (a, b) => Number(b.kind === 'vehicle') - Number(a.kind === 'vehicle') || a.createdAt.localeCompare(b.createdAt),
  );
}
