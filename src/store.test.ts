import { beforeEach, describe, expect, it } from 'vitest';
import { createPass, useRides, type Pass, type PassFields } from './passes';
import {
  cleanUrl,
  DEFAULT_WSF_URL,
  exportFile,
  loadPasses,
  loadSettings,
  mergePasses,
  parseExport,
  readPass,
  savePasses,
  saveSettings,
} from './store';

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

const T0 = new Date('2026-12-03T18:00:00Z');
const T1 = new Date('2026-12-05T18:00:00Z');
const fields = (over: Partial<PassFields> = {}): PassFields => ({
  kind: 'vehicle',
  name: 'Car',
  number: '1111222233334444555566',
  total: 20,
  remaining: 20,
  expires: '2027-02-20',
  order: '20261023-12345678',
  ...over,
});
const car = (): Pass => createPass(fields(), T0, 'car');
const walkOn = (): Pass => createPass(fields({ kind: 'passenger', name: 'Walk-on', number: '9999', total: 10, remaining: 10 }), T0, 'walk');

let storage: MemoryStorage;
beforeEach(() => (storage = new MemoryStorage()));

describe('passes in storage', () => {
  it('round-trips', () => {
    const passes = [useRides(car(), 2, T1), walkOn()];
    expect(savePasses(passes, storage)).toBe(true);
    expect(loadPasses(storage)).toEqual(passes);
  });

  it('starts empty, and survives corrupt data', () => {
    expect(loadPasses(storage)).toEqual([]);
    storage.setItem('wsf.passes.v1', '{not json');
    expect(loadPasses(storage)).toEqual([]);
    storage.setItem('wsf.passes.v1', '{"a":1}');
    expect(loadPasses(storage)).toEqual([]);
  });

  it('reports a failed write', () => {
    storage.full = true;
    expect(savePasses([car()], storage)).toBe(false);
  });

  it('drops unusable entries and repairs odd ones', () => {
    expect(readPass(null)).toBeNull();
    expect(readPass({ id: 'x' })).toBeNull();
    expect(readPass({ number: '123' })).toBeNull();
    expect(readPass({ id: 'x', number: ' 12 3 ', kind: 'boat', remaining: 'lots', expires: 'soon', log: [{ type: 'use' }, 7] })).toMatchObject({
      id: 'x',
      number: '123',
      kind: 'passenger',
      name: 'Passenger pass',
      total: 10,
      remaining: 10,
      expires: null,
      log: [],
    });
  });

  it('keeps one pass per id', () => {
    storage.setItem('wsf.passes.v1', JSON.stringify([car(), car()]));
    expect(loadPasses(storage)).toHaveLength(1);
  });
});

describe('settings', () => {
  it('defaults to the WSF store link', () => {
    expect(loadSettings(storage)).toEqual({ wsfUrl: DEFAULT_WSF_URL });
  });

  it('round-trips a custom link', () => {
    saveSettings({ wsfUrl: 'https://example.com/passes' }, storage);
    expect(loadSettings(storage).wsfUrl).toBe('https://example.com/passes');
  });

  it('accepts only web links', () => {
    expect(cleanUrl(' https://example.com/a?b=1 ')).toBe('https://example.com/a?b=1');
    expect(cleanUrl('javascript:alert(1)')).toBe(DEFAULT_WSF_URL);
    expect(cleanUrl('not a link')).toBe(DEFAULT_WSF_URL);
    expect(cleanUrl(undefined)).toBe(DEFAULT_WSF_URL);
  });
});

describe('backup files', () => {
  it('round-trips an export', () => {
    const passes = [car(), walkOn()];
    const text = JSON.stringify(exportFile(passes, { wsfUrl: DEFAULT_WSF_URL }, T1));
    expect(parseExport(text)).toEqual(passes);
  });

  it('rejects other files', () => {
    expect(() => parseExport('[]')).toThrow(/backup/);
    expect(() => parseExport('nope')).toThrow(/backup/);
    expect(() => parseExport(JSON.stringify({ app: 'other', passes: [] }))).toThrow(/backup/);
  });
});

describe('mergePasses', () => {
  it('adds passes that are new', () => {
    const r = mergePasses([car()], [walkOn()]);
    expect(r).toMatchObject({ added: 1, updated: 0, unchanged: 0 });
    expect(r.passes.map((p) => p.id)).toEqual(['car', 'walk']);
  });

  it('takes the more recently changed copy of the same pass', () => {
    const used = useRides(car(), 3, T1);
    const newer = mergePasses([car()], [{ ...used, id: 'other-phone' }]);
    expect(newer).toMatchObject({ added: 0, updated: 1, unchanged: 0 });
    expect(newer.passes[0]).toMatchObject({ id: 'car', remaining: 17 });

    const older = mergePasses([used], [car()]);
    expect(older).toMatchObject({ added: 0, updated: 0, unchanged: 1 });
    expect(older.passes[0].remaining).toBe(17);
  });

  it('gives a new pass a free id', () => {
    const r = mergePasses([car()], [{ ...walkOn(), id: 'car' }]);
    expect(new Set(r.passes.map((p) => p.id)).size).toBe(2);
  });
});
