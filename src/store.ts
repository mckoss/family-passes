// Persistence: passes and settings live in localStorage on this device, and can be exported to
// and imported from a JSON file.

import { isIsoDate, LOG_LIMIT, normalizeNumber, type LogEntry, type Pass, type PassKind } from './passes';

const PASSES_KEY = 'wsf.passes.v1';
const SETTINGS_KEY = 'wsf.settings.v1';

/** WSF's online store, on the multi-ride pass page. */
export const DEFAULT_WSF_URL = 'https://wave2go.wsdot.com/webstore/landingpage?cg=21&c=76';

export interface Settings {
  /** The page opened to buy, reload or check a pass. */
  wsfUrl: string;
}

export const EXPORT_APP = 'wsf-pass-manager';

export interface ExportFile {
  app: typeof EXPORT_APP;
  format: 1;
  exportedAt: string;
  passes: Pass[];
  settings: Settings;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback = ''): string => (typeof v === 'string' ? v : fallback);
const count = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(999, Math.max(0, Math.round(v))) : fallback;

function readLog(v: unknown): LogEntry[] {
  if (!Array.isArray(v)) return [];
  const out: LogEntry[] = [];
  for (const e of v) {
    if (!isObj(e) || typeof e.at !== 'string') continue;
    if (e.type === 'use' && typeof e.count === 'number') out.push({ at: e.at, type: 'use', count: count(e.count, 1) });
    else if (e.type === 'set' && typeof e.from === 'number' && typeof e.to === 'number')
      out.push({ at: e.at, type: 'set', from: count(e.from, 0), to: count(e.to, 0) });
  }
  return out.slice(-LOG_LIMIT);
}

/** Validate one stored or imported pass. Returns null for anything that isn't usable as a pass. */
export function readPass(v: unknown): Pass | null {
  if (!isObj(v)) return null;
  const number = normalizeNumber(str(v.number));
  const id = str(v.id);
  if (!number || !id) return null;
  const kind: PassKind = v.kind === 'vehicle' ? 'vehicle' : 'passenger';
  const total = Math.max(1, count(v.total, kind === 'vehicle' ? 20 : 10));
  const now = new Date(0).toISOString();
  const expires = str(v.expires);
  return {
    id,
    kind,
    name: str(v.name).trim() || (kind === 'vehicle' ? 'Vehicle pass' : 'Passenger pass'),
    number,
    total,
    remaining: count(v.remaining, total),
    expires: isIsoDate(expires) ? expires : null,
    order: str(v.order),
    log: readLog(v.log),
    createdAt: str(v.createdAt, now),
    updatedAt: str(v.updatedAt, str(v.createdAt, now)),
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
  return { wsfUrl: cleanUrl(isObj(v) ? v.wsfUrl : undefined) };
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

export function exportFile(passes: Pass[], settings: Settings, now: Date): ExportFile {
  return { app: EXPORT_APP, format: 1, exportedAt: now.toISOString(), passes, settings };
}

/** Read a backup file's passes. Throws if the text isn't a backup from this app. */
export function parseExport(text: string): Pass[] {
  const data = parse(text);
  if (!isObj(data) || data.app !== EXPORT_APP || !Array.isArray(data.passes)) {
    throw new Error('That file isn’t a Ferry Passes backup.');
  }
  return readPasses(data.passes);
}

export interface MergeResult {
  passes: Pass[];
  added: number;
  updated: number;
  unchanged: number;
}

/**
 * Merge imported passes into the current ones. A pass is the same pass if its number matches;
 * the copy changed most recently wins, so a ride counted on another phone isn't lost.
 */
export function mergePasses(current: Pass[], incoming: Pass[]): MergeResult {
  const passes = [...current];
  const ids = new Set(current.map((p) => p.id));
  let added = 0;
  let updated = 0;
  let unchanged = 0;
  for (const inc of incoming) {
    const i = passes.findIndex((p) => p.number === inc.number);
    if (i < 0) {
      let id = inc.id;
      while (ids.has(id)) id += 'x';
      ids.add(id);
      passes.push({ ...inc, id });
      added++;
    } else if (inc.updatedAt > passes[i].updatedAt) {
      passes[i] = { ...inc, id: passes[i].id };
      updated++;
    } else {
      unchanged++;
    }
  }
  return { passes, added, updated, unchanged };
}
