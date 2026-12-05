// The PIN lock, without its screens: the rule for a PIN, hashing and checking one, the record kept
// on the phone, how long to wait after wrong tries, and when to lock again. Nothing here touches
// the DOM; the clock and the storage are handed in. The screens are in lockui.ts.
//
// What the lock is, and isn't. It is a gate on the app's screen: it keeps someone who borrows or
// picks up the phone from opening the passes. It is NOT encryption. The passes sit in the browser's
// storage exactly as they do without a PIN, and whoever can read that storage (developer tools, a
// backup of the phone, another program on it) can read them, or simply delete the lock's record.
// Encrypting them with the PIN would not help much either: a 4-digit PIN has 10,000 values, and
// with the salt and hash in hand all of them can be tried in under an hour whatever the iteration
// count. So nothing here, and nothing the screens say, claims more than "asks for a PIN".

import { fromBase64Url, randomBytes, toBase64Url, utf8, type Bytes } from './family/codec';
import { isObj, time } from './store';

/** The one storage key the lock uses. Each phone has its own; it is never sent anywhere. */
export const LOCK_STORAGE_KEY = 'family.lock.v1';

export const PIN_MIN_DIGITS = 4;
export const PIN_MAX_DIGITS = 12;

/**
 * PBKDF2-SHA-256 rounds for a new PIN: roughly a quarter of a second on a phone, which is as long
 * as unlocking can take without feeling slow. Each record states its own count, so this can be
 * raised later without locking anyone out: old records keep verifying with the count they have.
 */
export const PIN_ITERATIONS = 600_000;
/** The most a stored record may ask for, so a damaged one can't hang the app. */
const MAX_ITERATIONS = 10_000_000;
const SALT_BYTES = 16;
const HASH_BYTES = 32;

/** Wrong tries in a row that cost nothing. */
export const FREE_TRIES = 5;
const FIRST_WAIT_MS = 30_000;
export const MAX_WAIT_MS = 15 * 60_000;

/** Out of view for longer than this, the app locks again. */
export const RELOCK_MS = 60_000;

/** What is kept on the phone. Never the PIN itself. */
export interface LockRecord {
  /** 16 random bytes, base64url. A new one for every PIN. */
  salt: string;
  /** PBKDF2-SHA-256 of the PIN with that salt: 32 bytes, base64url. */
  hash: string;
  /** The rounds that hash was made with. */
  iterations: number;
  /** Wrong tries in a row. */
  fails: number;
  /** No try is accepted before this moment (ms since the epoch). 0 when there is no wait. */
  until: number;
}

// ---------- the PIN ----------

/** What is wrong with a PIN someone wants to set, as a sentence for them, or '' if it will do. */
export function pinProblem(pin: string): string {
  if (!pin) return 'Enter a PIN.';
  if (!/^[0-9]+$/.test(pin)) return 'Use digits only.';
  if (pin.length < PIN_MIN_DIGITS) return `Use at least ${PIN_MIN_DIGITS} digits.`;
  if (pin.length > PIN_MAX_DIGITS) return `Use at most ${PIN_MAX_DIGITS} digits.`;
  return '';
}

/** 4 to 12 digits, and nothing else. */
export const isValidPin = (pin: string): boolean => pinProblem(pin) === '';

export async function hashPin(pin: string, salt: Bytes, iterations: number): Promise<Bytes> {
  const key = await crypto.subtle.importKey('raw', utf8(pin), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, HASH_BYTES * 8));
}

/** The record for a newly set PIN: a fresh salt, and no wrong tries. */
export async function makeLock(pin: string, iterations = PIN_ITERATIONS, salt: Bytes = randomBytes(SALT_BYTES)): Promise<LockRecord> {
  return { salt: toBase64Url(salt), hash: toBase64Url(await hashPin(pin, salt, iterations)), iterations, fails: 0, until: 0 };
}

/** Whether `pin` is the one the record was made for. */
export async function verifyPin(record: LockRecord, pin: string): Promise<boolean> {
  const want = fromBase64Url(record.hash);
  const got = await hashPin(pin, fromBase64Url(record.salt), record.iterations);
  // Every byte is compared, so the time taken doesn't say how many matched.
  let diff = want.length ^ got.length;
  for (let i = 0; i < want.length; i++) diff |= want[i] ^ (got[i] ?? 0);
  return diff === 0;
}

// ---------- the stored record ----------

function bytesOf(v: unknown, length: number): boolean {
  if (typeof v !== 'string') return false;
  try {
    return fromBase64Url(v).length === length;
  } catch {
    return false;
  }
}

/**
 * Read the stored record. Null when there is none, and also when it is damaged: a record that can't
 * be checked against would otherwise lock the phone's owner out for good, and since the lock is a
 * gate and not encryption (see the top of this file), whoever could damage it could as well remove it.
 */
export function readLock(raw: string | null): LockRecord | null {
  if (!raw) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(v) || !bytesOf(v.salt, SALT_BYTES) || !bytesOf(v.hash, HASH_BYTES)) return null;
  const iterations = v.iterations;
  if (typeof iterations !== 'number' || !Number.isSafeInteger(iterations) || iterations < 1 || iterations > MAX_ITERATIONS) return null;
  return { salt: v.salt as string, hash: v.hash as string, iterations, fails: time(v.fails), until: time(v.until) };
}

export function loadLock(storage: Storage = localStorage): LockRecord | null {
  try {
    return readLock(storage.getItem(LOCK_STORAGE_KEY));
  } catch {
    return null; // storage is blocked: nothing could have been stored
  }
}

/** Returns false if the browser refused the write (storage full or blocked). */
export function saveLock(record: LockRecord, storage: Storage = localStorage): boolean {
  try {
    storage.setItem(LOCK_STORAGE_KEY, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

export function clearLock(storage: Storage = localStorage): void {
  try {
    storage.removeItem(LOCK_STORAGE_KEY);
  } catch {
    /* storage is blocked: there was nothing to remove */
  }
}

// ---------- wrong tries ----------

/**
 * How long no try is accepted after `fails` wrong ones in a row: nothing for the first four, 30
 * seconds after the fifth, and twice as long after each one more, up to 15 minutes.
 */
export function waitAfter(fails: number): number {
  if (fails < FREE_TRIES) return 0;
  return Math.min(FIRST_WAIT_MS * 2 ** (fails - FREE_TRIES), MAX_WAIT_MS);
}

/** The record after one more wrong try at `now`. */
export function afterWrong(record: LockRecord, now: number): LockRecord {
  const fails = record.fails + 1;
  const wait = waitAfter(fails);
  return { ...record, fails, until: wait ? now + wait : 0 };
}

/** The record after the right PIN: the count starts again. */
export function afterRight(record: LockRecord): LockRecord {
  return { ...record, fails: 0, until: 0 };
}

/** How much of the wait is left at `now`, in ms. 0 when a try is accepted. */
export function waitLeft(record: LockRecord, now: number): number {
  return Math.max(0, record.until - now);
}

/**
 * The record as it should stand at `now`. The wait is kept as a time of day, so a clock that was
 * set back would stretch it, for years if the clock was far off. A wait longer than the one its
 * count calls for starts again from `now` instead. (A clock set forward ends the wait early. The
 * page has no clock that can't be set, and the lock is a gate, not a vault.)
 */
export function settle(record: LockRecord, now: number): LockRecord {
  const most = waitAfter(record.fails);
  return record.until - now > most ? { ...record, until: most ? now + most : 0 } : record;
}

/** A wait in words, for after “Try again in”: “30 seconds”, “1 minute”, “15 minutes”. A started second or minute counts as a whole one. */
export function waitText(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds < 60) return `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

// ---------- locking again ----------

/**
 * Whether the app, out of view since `hiddenAt` (null: it wasn't), locks on coming back at `now`.
 * A clock that went backwards meanwhile says nothing about how long it was, so that locks too.
 */
export function shouldRelock(hiddenAt: number | null, now: number): boolean {
  return hiddenAt !== null && (now - hiddenAt > RELOCK_MS || now < hiddenAt);
}
