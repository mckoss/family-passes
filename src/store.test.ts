import { beforeEach, describe, expect, it } from 'vitest';
import { createPass, undoLast, useRides, type Pass, type PassFields } from './passes';
import { cleanUrl, cleanUser, DEFAULT_WSF_URL, exportFile, loadPasses, loadSettings, parseExport, readPass, savePasses, saveSettings } from './store';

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
  notes: '',
  photo: null,
  ...over,
});
const car = (): Pass => createPass(fields(), T0, 'car', 'Mike');
const walkOn = (): Pass => createPass(fields({ kind: 'passenger', name: 'Walk-on', number: '9999', total: 10, remaining: 7 }), T0, 'walk', 'Debbie');

let storage: MemoryStorage;
beforeEach(() => (storage = new MemoryStorage()));

describe('passes in storage', () => {
  it('round-trips', () => {
    const passes = [undoLast(useRides(useRides(car(), 2, T1, 'Mike'), 1, T1, 'Debbie'))!, walkOn()];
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
    const odd = {
      id: 'x',
      number: ' 12 3 ',
      kind: 'boat',
      total: 'lots',
      expires: 'soon',
      events: [{ type: 'use' }, 7, { at: 5000, by: 'Mike', type: 'use', n: 2.4 }, { at: 5000, by: 'Mike', type: 'use', n: 2 }, { at: 1000, type: 'set', n: 9, undone: true }],
    };
    expect(readPass(odd)).toEqual({
      id: 'x',
      number: '123',
      kind: 'passenger',
      name: 'Passenger pass',
      total: 10,
      expires: null,
      order: '',
      // Sorted by time, one event per moment and person, counts whole.
      events: [
        { at: 1000, by: '', type: 'set', n: 9, undone: true },
        { at: 5000, by: 'Mike', type: 'use', n: 2 },
      ],
      createdAt: 0,
      editedAt: 0,
    });
  });

  it('keeps who added a pass, and loads passes saved before that was recorded', () => {
    savePasses([car()], storage);
    expect(loadPasses(storage)[0].addedBy).toBe('Mike');
    const { addedBy: _none, ...old } = car();
    savePasses([old], storage);
    expect(loadPasses(storage)).toEqual([old]);
    expect('addedBy' in loadPasses(storage)[0]).toBe(false);
  });

  it('tidies the name of who added a pass', () => {
    expect(readPass({ ...car(), addedBy: '  Mary   Jo ' })?.addedBy).toBe('Mary Jo');
    expect('addedBy' in readPass({ ...car(), addedBy: 7 })!).toBe(false);
  });

  it('keeps one pass per id', () => {
    storage.setItem('wsf.passes.v1', JSON.stringify([car(), car()]));
    expect(loadPasses(storage)).toHaveLength(1);
  });
});

describe('settings', () => {
  it('defaults to the WSF store link and no name', () => {
    expect(loadSettings(storage)).toEqual({ wsfUrl: DEFAULT_WSF_URL, user: '' });
  });

  it('round-trips a custom link and the name', () => {
    saveSettings({ wsfUrl: 'https://example.com/passes', user: 'Debbie' }, storage);
    expect(loadSettings(storage)).toEqual({ wsfUrl: 'https://example.com/passes', user: 'Debbie' });
  });

  it('tidies names', () => {
    expect(cleanUser('  Mary   Jo ')).toBe('Mary Jo');
    expect(cleanUser('x'.repeat(40))).toHaveLength(24);
    expect(cleanUser(undefined)).toBe('');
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
    const text = JSON.stringify(exportFile(passes, T1));
    expect(parseExport(text)).toEqual({ passes, photos: {} });
    expect(parseExport(text).passes.map((p) => p.addedBy)).toEqual(['Mike', 'Debbie']);
  });

  it('rejects other files', () => {
    expect(() => parseExport('[]')).toThrow(/backup/);
    expect(() => parseExport('nope')).toThrow(/backup/);
    expect(() => parseExport(JSON.stringify({ app: 'other', passes: [] }))).toThrow(/backup/);
  });
});

describe('other passes, notes and photos in storage', () => {
  const PHOTO = 'AAAAAAAAAAAAAAAAAAAAAA';
  const zoo = (): Pass =>
    createPass(fields({ kind: 'other', name: 'Zoo', number: '', total: 0, remaining: 0, notes: 'Family level', photo: PHOTO }), T0, 'zoo', 'Mike');

  it('round-trips a pass that isn’t a ferry pass', () => {
    expect(readPass(JSON.parse(JSON.stringify(zoo())))).toEqual(zoo());
  });

  it('reads a damaged pass leniently', () => {
    expect(readPass({ ...zoo(), total: -3, notes: 7, photo: 'nope' })).toMatchObject({ kind: 'other', total: 0 });
    expect(readPass({ ...zoo(), photo: 'nope' })).not.toHaveProperty('photo');
    // A kind this version doesn't know is kept as a passenger pass, as before.
    expect(readPass({ ...car(), kind: 'boat' })?.kind).toBe('passenger');
    expect(readPass({ ...car(), kind: 'vehicle', total: 0 })?.total).toBe(1);
  });

  it('a backup carries the photos of its passes, and only those', () => {
    const file = exportFile([car(), zoo()], T1, { [PHOTO]: 'aGVsbG8=' });
    expect(file.photos).toEqual({ [PHOTO]: 'aGVsbG8=' });
    expect(exportFile([car()], T1)).not.toHaveProperty('photos');
    const text = JSON.stringify({ ...file, photos: { [PHOTO]: 'aGVsbG8=', BBBBBBBBBBBBBBBBBBBBBB: 'aGVsbG8=', [`x${PHOTO}`]: 5 } });
    expect(parseExport(text)).toEqual({ passes: [car(), zoo()], photos: { [PHOTO]: 'aGVsbG8=' } });
    // Not base64: left out, and the passes are still restored.
    const bad = JSON.stringify({ ...file, photos: { [PHOTO]: '<script>' } });
    expect(parseExport(bad)).toEqual({ passes: [car(), zoo()], photos: {} });
  });
});
