// Persistence: passes and settings live in localStorage on this device, and can be exported to
// and imported from a JSON file.

import {
  clampCount,
  cleanNotes,
  compareEvents,
  DEFAULT_RIDES,
  defaultName,
  isIsoDate,
  isPhotoId,
  minTotal,
  normalizeNumber,
  type Pass,
  type PassKind,
  type RideEvent,
} from './passes';

const PASSES_KEY = 'wsf.passes.v1';
const SETTINGS_KEY = 'wsf.settings.v1';

/** WSF's online store, on the multi-ride pass page. */
export const DEFAULT_WSF_URL = 'https://wave2go.wsdot.com/webstore/landingpage?cg=21&c=76';

export interface Settings {
  /** The page opened to buy, reload or check a pass. */
  wsfUrl: string;
  /** Who uses this phone; recorded with each ride. Empty until they have been asked. */
  user: string;
}

export const EXPORT_APP = 'wsf-pass-manager';

export interface ExportFile {
  app: typeof EXPORT_APP;
  format: 1;
  exportedAt: string;
  passes: Pass[];
  /** The passes' photos, by photo ID, each as base64 of a JPEG. Absent when no pass has one. */
  photos?: Record<string, string>;
}

type Json = Record<string, unknown>;
/** A plain object, as opposed to an array, null or a primitive. */
export const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
/** A time in ms since the epoch, or `fallback` for anything that isn't a whole, non-negative number. */
export const time = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : fallback);

/** A person's name as stored: trimmed, single-spaced, at most 24 characters. */
export function cleanUser(v: unknown): string {
  return str(v).replace(/\s+/g, ' ').trim().slice(0, 24);
}

function readEvents(v: unknown): RideEvent[] {
  if (!Array.isArray(v)) return [];
  const out = new Map<string, RideEvent>();
  for (const e of v) {
    if (!isObj(e) || typeof e.n !== 'number' || (e.type !== 'use' && e.type !== 'set')) continue;
    const at = time(e.at, -1);
    if (at < 0) continue;
    const event: RideEvent = { at, by: str(e.by), type: e.type, n: clampCount(e.n), ...(e.undone === true ? { undone: true as const } : {}) };
    out.set(`${event.at}|${event.by}`, event);
  }
  return [...out.values()].sort(compareEvents);
}

/** Validate one stored or imported pass. Returns null for anything that isn't usable as a pass. */
export function readPass(v: unknown): Pass | null {
  if (!isObj(v)) return null;
  const number = normalizeNumber(str(v.number));
  const id = str(v.id);
  if (!number || !id) return null;
  const kind: PassKind = v.kind === 'vehicle' || v.kind === 'other' ? v.kind : 'passenger';
  const expires = str(v.expires);
  const createdAt = time(v.createdAt);
  const addedBy = cleanUser(v.addedBy);
  const notes = cleanNotes(v.notes);
  return {
    id,
    kind,
    name: str(v.name).trim() || defaultName(kind),
    number,
    total: typeof v.total === 'number' ? clampCount(v.total, minTotal(kind)) : DEFAULT_RIDES[kind],
    expires: isIsoDate(expires) ? expires : null,
    order: str(v.order),
    events: readEvents(v.events),
    createdAt,
    editedAt: time(v.editedAt, createdAt),
    ...(addedBy ? { addedBy } : {}),
    ...(notes ? { notes } : {}),
    ...(isPhotoId(v.photo) ? { photo: v.photo } : {}),
    ...(v.archived === true ? { archived: true as const } : {}),
  };
}

function readPasses(v: unknown): Pass[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: Pass[] = [];
  for (const item of v) {
    const p = readPass(item);
    if (p && !seen.has(p.id)) {
      seen.add(p.id);
      out.push(p);
    }
  }
  return out;
}

/** Only http(s) links are accepted, so a stored or imported value can't become a script URL. */
export function cleanUrl(v: unknown): string {
  if (typeof v !== 'string') return DEFAULT_WSF_URL;
  try {
    const u = new URL(v.trim());
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : DEFAULT_WSF_URL;
  } catch {
    return DEFAULT_WSF_URL;
  }
}

function readSettings(v: unknown): Settings {
  const o = isObj(v) ? v : {};
  return { wsfUrl: cleanUrl(o.wsfUrl), user: cleanUser(o.user) };
}

function parse(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function loadPasses(storage: Storage = localStorage): Pass[] {
  return readPasses(parse(storage.getItem(PASSES_KEY)));
}

/** Returns false if the browser refused the write (storage full or blocked). */
export function savePasses(passes: Pass[], storage: Storage = localStorage): boolean {
  try {
    storage.setItem(PASSES_KEY, JSON.stringify(passes));
    return true;
  } catch {
    return false;
  }
}

export function loadSettings(storage: Storage = localStorage): Settings {
  return readSettings(parse(storage.getItem(SETTINGS_KEY)));
}

export function saveSettings(settings: Settings, storage: Storage = localStorage): boolean {
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

export function exportFile(passes: Pass[], now: Date, photos: Record<string, string> = {}): ExportFile {
  const file: ExportFile = { app: EXPORT_APP, format: 1, exportedAt: now.toISOString(), passes };
  return Object.keys(photos).length ? { ...file, photos } : file;
}

/** Read a backup file's passes, and the photos it holds for them. Throws if the text isn't a backup from this app. */
export function parseExport(text: string): { passes: Pass[]; photos: Record<string, string> } {
  const data = parse(text);
  if (!isObj(data) || data.app !== EXPORT_APP || !Array.isArray(data.passes)) {
    throw new Error('That file isn’t a Family Passes backup.');
  }
  const passes = readPasses(data.passes);
  const wanted = new Set(passes.map((p) => p.photo));
  const photos: Record<string, string> = {};
  for (const [id, base64] of Object.entries(isObj(data.photos) ? data.photos : {})) {
    if (wanted.has(id) && typeof base64 === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(base64)) photos[id] = base64;
  }
  return { passes, photos };
}
