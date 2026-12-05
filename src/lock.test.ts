import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { eraseLocalData } from './erase';
import { fromBase64Url, toBase64Url } from './family/codec';
import {
  afterRight,
  afterWrong,
  clearLock,
  FREE_TRIES,
  hashPin,
  isValidPin,
  loadLock,
  LOCK_STORAGE_KEY,
  makeLock,
  MAX_WAIT_MS,
  PIN_ITERATIONS,
  pinProblem,
  readLock,
  RELOCK_MS,
  saveLock,
  settle,
  shouldRelock,
  verifyPin,
  waitAfter,
  waitLeft,
  waitText,
  type LockRecord,
} from './lock';

class MemoryStorage implements Storage {
  private data = new Map<string, string>();
  full = false;
  get length() {
    return this.data.size;
  }
  clear() {
    this.data.clear();
  }
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  key(i: number) {
    return [...this.data.keys()][i] ?? null;
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
  setItem(k: string, v: string) {
    if (this.full) throw new DOMException('full', 'QuotaExceededError');
    this.data.set(k, v);
  }
}

/** Few rounds, so the tests are quick. What is tested doesn't depend on how many. */
const FAST = 1000;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const NOW = Date.UTC(2026, 11, 5, 20, 0, 0);

let storage: MemoryStorage;
beforeEach(() => (storage = new MemoryStorage()));

describe('the rule for a PIN', () => {
  it('takes 4 to 12 digits', () => {
    for (const pin of ['4821', '0000', '48210', '123456789012']) expect(isValidPin(pin), pin).toBe(true);
  });

  it('refuses anything shorter, longer or not all digits, and says why', () => {
    expect(pinProblem('')).toBe('Enter a PIN.');
    expect(pinProblem('482')).toBe('Use at least 4 digits.');
    expect(pinProblem('1234567890123')).toBe('Use at most 12 digits.');
    for (const pin of ['48a1', '4821 ', ' 4821', '48-21', '4 821', '48.1', '-4821', '４８２１', '٤٨٢١', 'abcd']) {
      expect(pinProblem(pin), JSON.stringify(pin)).toBe('Use digits only.');
      expect(isValidPin(pin)).toBe(false);
    }
  });
});

describe('hashing and checking a PIN', () => {
  it('accepts the right PIN and refuses a wrong one', async () => {
    const record = await makeLock('4821', FAST);
    expect(await verifyPin(record, '4821')).toBe(true);
    for (const wrong of ['4822', '1284', '48210', '482', '', '04821']) expect(await verifyPin(record, wrong), wrong).toBe(false);
  });

  it('keeps a 16-byte salt and a 32-byte hash, never the PIN', async () => {
    const record = await makeLock('4821', FAST);
    expect(fromBase64Url(record.salt)).toHaveLength(16);
    expect(fromBase64Url(record.hash)).toHaveLength(32);
    expect(record).toEqual({ salt: record.salt, hash: record.hash, iterations: FAST, fails: 0, until: 0 });
    expect(JSON.stringify(record)).not.toContain('4821');
  });

  it('gives the same PIN a different salt and hash each time', async () => {
    const [a, b] = await Promise.all([makeLock('4821', FAST), makeLock('4821', FAST)]);
    expect(a.salt).not.toBe(b.salt);
    expect(a.hash).not.toBe(b.hash);
    expect(await verifyPin(a, '4821')).toBe(true);
    expect(await verifyPin(b, '4821')).toBe(true);
  });

  it('is PBKDF2-SHA-256, checked against a published test vector', async () => {
    // RFC 7914, section 11: password "passwd", salt "salt", 1 round, first 32 bytes.
    const salt = new Uint8Array([...'salt'].map((c) => c.charCodeAt(0)));
    const hex = Array.from(await hashPin('passwd', salt, 1), (b) => b.toString(16).padStart(2, '0')).join('');
    expect(hex).toBe('55ac046e56e3089fec1691c22544b605f94185216dde0465e68b9d57c20dacbc');
  });

  it('checks a record against the round count it states, not today’s', async () => {
    const old = await makeLock('4821', 250);
    const current = await makeLock('4821'); // today's count
    expect(old.iterations).toBe(250);
    expect(current.iterations).toBe(PIN_ITERATIONS);
    expect(await verifyPin(old, '4821')).toBe(true);
    expect(await verifyPin(old, '4822')).toBe(false);
    expect(await verifyPin(current, '4821')).toBe(true);
    // The count is part of what is hashed: the same salt with another count is another hash.
    expect(await verifyPin({ ...old, iterations: 251 }, '4821')).toBe(false);
  });
});

describe('the stored record', () => {
  it('round-trips, with the count of wrong tries and the wait', async () => {
    const record = { ...(await makeLock('4821', FAST)), fails: 6, until: NOW + MINUTE };
    expect(saveLock(record, storage)).toBe(true);
    expect(loadLock(storage)).toEqual(record);
    expect(Object.keys(JSON.parse(storage.getItem(LOCK_STORAGE_KEY)!)).sort()).toEqual(['fails', 'hash', 'iterations', 'salt', 'until']);
    clearLock(storage);
    expect(loadLock(storage)).toBeNull();
  });

  it('is looked for under the same key by the script that runs before the app loads', () => {
    expect(LOCK_STORAGE_KEY).toBe('family.lock.v1');
    expect(readFileSync(new URL('../public/lock-boot.js', import.meta.url), 'utf8')).toContain(`localStorage.getItem('${LOCK_STORAGE_KEY}')`);
  });

  it('is nothing when missing', () => {
    expect(loadLock(storage)).toBeNull();
    expect(readLock(null)).toBeNull();
    expect(readLock('')).toBeNull();
  });

  it('is nothing when damaged', async () => {
    const good = await makeLock('4821', FAST);
    expect(readLock(JSON.stringify(good))).toEqual(good);
    const damaged: unknown[] = [
      'not json',
      '{"salt":',
      null,
      [],
      'text',
      42,
      {},
      { ...good, salt: undefined },
      { ...good, hash: undefined },
      { ...good, salt: good.salt.slice(2) }, // too short
      { ...good, hash: `${good.hash}AAAA` }, // too long
      { ...good, salt: '!!!!!!!!!!!!!!!!!!!!!!' },
      { ...good, hash: 42 },
      { ...good, iterations: undefined },
      { ...good, iterations: '1000' },
      { ...good, iterations: 0 },
      { ...good, iterations: -5 },
      { ...good, iterations: 1.5 },
      { ...good, iterations: 1e12 }, // would hang the phone
    ];
    for (const v of damaged) expect(readLock(typeof v === 'string' ? v : JSON.stringify(v)), JSON.stringify(v)).toBeNull();
  });

  it('starts the count again when only the count or the wait is damaged', async () => {
    const good = await makeLock('4821', FAST);
    for (const bad of [undefined, -1, 1.5, 'many', null]) {
      expect(readLock(JSON.stringify({ ...good, fails: bad, until: bad }))).toEqual(good);
    }
  });

  it('reports a refused write, and reads nothing from storage that is blocked', async () => {
    storage.full = true;
    expect(saveLock(await makeLock('4821', FAST), storage)).toBe(false);
    const blocked = {
      getItem: () => {
        throw new DOMException('blocked', 'SecurityError');
      },
    } as unknown as Storage;
    expect(loadLock(blocked)).toBeNull();
  });
});

describe('waiting after wrong tries', () => {
  it('lets four wrong tries go, then waits 30 seconds, doubling up to 15 minutes', () => {
    expect([0, 1, 2, 3, 4].map(waitAfter)).toEqual([0, 0, 0, 0, 0]);
    expect(FREE_TRIES).toBe(5);
    expect([5, 6, 7, 8, 9].map(waitAfter)).toEqual([30 * SECOND, MINUTE, 2 * MINUTE, 4 * MINUTE, 8 * MINUTE]);
    expect(waitAfter(10)).toBe(15 * MINUTE); // not 16
    expect(waitAfter(11)).toBe(15 * MINUTE);
    expect(waitAfter(5000)).toBe(MAX_WAIT_MS);
  });

  const record = (over: Partial<LockRecord> = {}): LockRecord => ({ salt: toBase64Url(new Uint8Array(16)), hash: toBase64Url(new Uint8Array(32)), iterations: FAST, fails: 0, until: 0, ...over });

  it('counts each wrong try and sets the wait from the fifth', () => {
    let r = record();
    for (let i = 1; i <= 4; i++) {
      r = afterWrong(r, NOW);
      expect(r).toMatchObject({ fails: i, until: 0 });
      expect(waitLeft(r, NOW)).toBe(0);
    }
    r = afterWrong(r, NOW);
    expect(r).toMatchObject({ fails: 5, until: NOW + 30 * SECOND });
    expect(waitLeft(r, NOW)).toBe(30 * SECOND);
    expect(waitLeft(r, NOW + 29 * SECOND)).toBe(SECOND);
    expect(waitLeft(r, NOW + 30 * SECOND)).toBe(0);
    expect(waitLeft(r, NOW + 5 * MINUTE)).toBe(0);
    // The next wrong try, once the wait is over, waits twice as long.
    r = afterWrong(r, NOW + MINUTE);
    expect(r).toMatchObject({ fails: 6, until: NOW + 2 * MINUTE });
    // The salt and hash are untouched throughout.
    expect(r).toMatchObject({ salt: record().salt, hash: record().hash, iterations: FAST });
  });

  it('starts again after the right PIN', () => {
    const r = afterRight(record({ fails: 7, until: NOW + MINUTE }));
    expect(r).toEqual(record());
    expect(afterWrong(r, NOW)).toMatchObject({ fails: 1, until: 0 });
  });

  it('doesn’t let a clock that was set back stretch the wait', () => {
    const waiting = record({ fails: 5, until: NOW + 30 * SECOND });
    expect(settle(waiting, NOW)).toBe(waiting);
    expect(settle(waiting, NOW + 10 * SECOND)).toBe(waiting);
    expect(settle(waiting, NOW + MINUTE)).toBe(waiting); // over: nothing to do
    // The clock now says a year earlier: the 30 seconds start again, they don't become a year.
    const yearBack = NOW - 365 * 24 * 60 * MINUTE;
    expect(settle(waiting, yearBack)).toEqual({ ...waiting, until: yearBack + 30 * SECOND });
    // A wait with no wrong tries to explain it is dropped.
    expect(settle(record({ fails: 2, until: NOW + MINUTE }), NOW)).toEqual(record({ fails: 2 }));
  });

  it('says how long is left in seconds, then minutes, never less than there is', () => {
    expect(waitText(30 * SECOND)).toBe('30 seconds');
    expect(waitText(29_001)).toBe('30 seconds');
    expect(waitText(1_000)).toBe('1 second');
    expect(waitText(1)).toBe('1 second');
    expect(waitText(59 * SECOND)).toBe('59 seconds');
    expect(waitText(MINUTE)).toBe('1 minute');
    expect(waitText(MINUTE + 1)).toBe('2 minutes');
    expect(waitText(4 * MINUTE)).toBe('4 minutes');
    expect(waitText(15 * MINUTE)).toBe('15 minutes');
  });
});

describe('locking again', () => {
  it('locks after more than a minute out of view', () => {
    expect(RELOCK_MS).toBe(MINUTE);
    expect(shouldRelock(null, NOW)).toBe(false); // it wasn't out of view
    expect(shouldRelock(NOW, NOW)).toBe(false);
    expect(shouldRelock(NOW - 59 * SECOND, NOW)).toBe(false);
    expect(shouldRelock(NOW - MINUTE, NOW)).toBe(false);
    expect(shouldRelock(NOW - MINUTE - 1, NOW)).toBe(true);
    expect(shouldRelock(NOW - 60 * MINUTE, NOW)).toBe(true);
  });

  it('locks when the clock went backwards meanwhile', () => {
    expect(shouldRelock(NOW, NOW - 1)).toBe(true);
  });
});

describe('erasing the phone', () => {
  it('removes everything the app stored, the lock included', async () => {
    storage.setItem('wsf.passes.v1', '[{"id":"car"}]');
    storage.setItem('wsf.settings.v1', '{"user":"Mike"}');
    storage.setItem('family.v1', '{"removed":false}');
    saveLock(await makeLock('4821', FAST), storage);
    storage.setItem('something.added.later', 'x');
    let photosErased = 0;
    await eraseLocalData(storage, async () => void photosErased++);
    expect(storage.length).toBe(0);
    expect(loadLock(storage)).toBeNull();
    expect(photosErased).toBe(1);
  });

  it('still erases the rest when the photos can’t be deleted', async () => {
    storage.setItem('wsf.passes.v1', '[{"id":"car"}]');
    await eraseLocalData(storage, () => Promise.reject(new Error('IndexedDB is blocked')));
    expect(storage.length).toBe(0);
  });
});
