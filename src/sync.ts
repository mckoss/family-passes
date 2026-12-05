// Sync codes: a compact text form of passes and their ride history, small enough to show as a QR
// code on one phone and scan with another, or to send as a link. There is no server; a phone
// learns about rides recorded elsewhere only by reading another phone's code.
//
// Format:
//   payload = head "~" names "~" pass ("~" pass)*
//   head    = version "." chunkIndex "." chunkCount      (decimal, index from 1)
//   names   = name ("-" name)*                           first is the sender; events refer to these by index
//   pass    = number "_" kind "_" name "_" total "_" expires "_" order "_" editedAt "_" events
//             and in version 2 also "_" notes "_" photo  (the photo's ID; the picture itself is too big for a code)
//   kind    = "v" | "p", and in version 2 also "o";  expires = YYYYMMDD or empty;  editedAt = seconds, base 36
// Version 2 is written only when a pass needs it (it isn't a ferry pass, or has notes or a photo),
// so that a phone with an older version of the app can still read a code of ferry passes.
//   events  = event ("-" event)*, in time order, or empty
//   event   = time "." nameIndex "." ("s"? count) "x"?   time = seconds (base 36) since the previous
//             event, or since the epoch for the first; "s" marks a count correction; "x" = undone
// Free text is percent-encoded, punctuation included, with "." standing for a space. A payload is
// therefore made only of letters, digits and "% ~ _ . -", which no messaging app or URL parser
// rewrites, so a link survives being sent around.

import { clampCount, cleanNotes, defaultName, history, isIsoDate, isPhotoId, minTotal, normalizeNumber, type Pass, type PassKind, type RideEvent } from './passes';

/** The newest format this app reads. */
export const SYNC_VERSION = 2;
/** URL fragment that carries a payload: <app url>#sync=<payload>. */
export const SYNC_HASH = '#sync=';

/**
 * Longest payload put in one QR code. With the app's URL in front this stays around QR version 20
 * (97 modules a side), which one phone can read comfortably off another's screen.
 */
export const CHUNK_LIMIT = 700;

export class SyncError extends Error {}

const hex = (c: string): string => `%${c.charCodeAt(0).toString(16).toUpperCase()}`;
const enc = (s: string): string => encodeURIComponent(s).replace(/[-_.~!*'()]/g, hex).replace(/%20/g, '.');
const dec = (s: string): string => decodeURIComponent(s.replace(/\./g, '%20'));
const sec = (ms: number): number => Math.floor(ms / 1000);

const KIND_CODE: Record<PassKind, string> = { vehicle: 'v', passenger: 'p', other: 'o' };
const KIND_OF: Record<string, PassKind> = { v: 'vehicle', p: 'passenger', o: 'other' };

/** Whether the pass can only be written in version 2. */
const needsV2 = (p: Pass): boolean => p.kind === 'other' || !!p.notes || !!p.photo;

function encodePass(p: Pass, names: string[], version: number): string {
  const nameIndex = (by: string) => {
    let i = names.indexOf(by);
    if (i < 0) i = names.push(by) - 1;
    return i.toString(36);
  };
  let prev = 0;
  const events = history(p).map(({ event: e }) => {
    const t = sec(e.at);
    const out = `${(t - prev).toString(36)}.${nameIndex(e.by)}.${e.type === 'set' ? 's' : ''}${e.n}${e.undone ? 'x' : ''}`;
    prev = t;
    return out;
  });
  return [
    enc(p.number),
    KIND_CODE[p.kind],
    enc(p.name),
    p.total,
    p.expires ? p.expires.replace(/-/g, '') : '',
    enc(p.order),
    sec(p.editedAt).toString(36),
    events.join('-'),
    ...(version >= 2 ? [enc(p.notes ?? ''), enc(p.photo ?? '')] : []),
  ].join('_');
}

/** One payload holding all of `passes`, marked as chunk `index` of `count`. */
export function encodeSync(passes: Pass[], sender: string, index = 1, count = 1): string {
  const names = [sender];
  const version = passes.some(needsV2) ? 2 : 1;
  const body = passes.map((p) => encodePass(p, names, version));
  return [`${version}.${index}.${count}`, names.map(enc).join('-'), ...body].join('~');
}

/**
 * Keep only the most recent `keep` events (or a few less), standing in for the rest with one
 * summary event that states the count at that point. The count after it is unchanged, and stays
 * unchanged when the result is merged with a copy that still has the full history: the summary
 * sorts after every event it replaces and before every event kept.
 */
export function trimEvents(p: Pass, keep: number): Pass {
  const steps = history(p);
  let cut = steps.length - Math.max(0, keep);
  if (cut <= 0) return p;
  // Don't split events recorded at the same moment across the summary.
  while (cut < steps.length && steps[cut].event.at === steps[cut - 1].event.at) cut++;
  const last = steps[cut - 1];
  const summary: RideEvent = { at: last.event.at, by: '', type: 'set', n: last.after };
  return { ...p, events: [summary, ...steps.slice(cut).map((s) => s.event)] };
}

/**
 * Split passes into as few payloads as fit the limit, one QR code each. A pass whose history is
 * too long for a code on its own is sent with its oldest events summarized.
 */
export function syncChunks(passes: Pass[], sender: string, limit = CHUNK_LIMIT): string[] {
  const fitted = passes.map((p) => {
    let keep = p.events.length;
    let out = p;
    while (keep > 0 && encodeSync([out], sender, 9, 9).length > limit) {
      keep = Math.floor(keep * 0.75);
      out = trimEvents(p, keep);
    }
    return out;
  });
  const groups: Pass[][] = [];
  for (const p of fitted) {
    const last = groups.at(-1);
    if (last && encodeSync([...last, p], sender, 9, 9).length <= limit) last.push(p);
    else groups.push([p]);
  }
  return groups.map((g, i) => encodeSync(g, sender, i + 1, groups.length));
}

export function syncUrl(appUrl: string, payload: string): string {
  return `${appUrl.replace(/#.*$/, '')}${SYNC_HASH}${payload}`;
}

/** The payload in a scanned code or pasted link, or null if the text isn't a sync code. */
export function extractPayload(text: string): string | null {
  const t = text.trim();
  const i = t.indexOf(SYNC_HASH);
  const payload = i >= 0 ? t.slice(i + SYNC_HASH.length) : t;
  return /^\d+\.\d+\.\d+~[^~]*~./.test(payload) ? payload : null;
}

export interface SyncData {
  sender: string;
  index: number;
  count: number;
  passes: Pass[];
}

const int36 = (s: string): number => (/^[0-9a-z]+$/.test(s) ? parseInt(s, 36) : NaN);
const int10 = (s: string): number => (/^\d+$/.test(s) ? Number(s) : NaN);

function need(ok: boolean): asserts ok {
  if (!ok) throw new SyncError('That code is damaged or isn’t a Family Passes code.');
}

function decodePass(text: string, names: string[], now: Date, newId: () => string, version: number): Pass {
  const f = text.split('_');
  need(f.length === (version >= 2 ? 10 : 8));
  const number = normalizeNumber(dec(f[0]));
  const kind = Object.hasOwn(KIND_OF, f[1]) ? KIND_OF[f[1]] : undefined;
  const total = int10(f[3]);
  const editedAt = int36(f[6]) * 1000;
  need(!!number && !!kind && (version >= 2 || kind !== 'other') && total >= minTotal(kind) && total <= 999 && Number.isFinite(editedAt));
  const notes = version >= 2 ? cleanNotes(dec(f[8])) : '';
  const photo = version >= 2 ? dec(f[9]) : '';
  need(!photo || isPhotoId(photo));
  let expires: string | null = null;
  if (f[4]) {
    expires = f[4].replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3');
    need(isIsoDate(expires));
  }
  let t = 0;
  const events: RideEvent[] = (f[7] ? f[7].split('-') : []).map((item) => {
    const m = /^([0-9a-z]+)\.([0-9a-z]+)\.(s?)(\d+)(x?)$/.exec(item);
    need(!!m);
    t += int36(m[1]);
    const by = names[int36(m[2])];
    need(by !== undefined && Number.isSafeInteger(t * 1000));
    return { at: t * 1000, by, type: m[3] ? 'set' : 'use', n: clampCount(Number(m[4])), ...(m[5] ? { undone: true as const } : {}) };
  });
  return {
    id: newId(),
    kind,
    name: dec(f[2]).trim().slice(0, 60) || defaultName(kind),
    number,
    total,
    expires,
    order: dec(f[5]).trim().slice(0, 40),
    events,
    createdAt: now.getTime(),
    editedAt,
    ...(notes ? { notes } : {}),
    ...(photo ? { photo } : {}),
  };
}

/** Read a payload. Throws SyncError if it isn't one this version understands. */
export function decodeSync(payload: string, now: Date, newId: () => string): SyncData {
  const parts = payload.split('~');
  need(parts.length >= 3);
  const [version, index, count] = parts[0].split('.').map(int10);
  if (version > SYNC_VERSION) throw new SyncError('That code comes from a newer version of Family Passes. Update this phone’s app and try again.');
  need(version >= 1 && index >= 1 && count >= index);
  try {
    const names = parts[1].split('-').map((n) => dec(n).slice(0, 40));
    return { sender: names[0], index, count, passes: parts.slice(2).map((p) => decodePass(p, names, now, newId, version)) };
  } catch (err) {
    if (err instanceof SyncError) throw err;
    throw new SyncError('That code is damaged or isn’t a Family Passes code.'); // malformed percent-encoding
  }
}
