import { describe, expect, it } from 'vitest';
import { createPass, mergePass, remainingOf, setRemaining, undoLast, useRides, type Pass, type PassFields } from './passes';
import { CHUNK_LIMIT, decodeSync, encodeSync, extractPayload, SyncError, syncChunks, syncUrl, trimEvents } from './sync';

const T0 = new Date('2026-12-03T18:00:00Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const NOW = at(10_000);

const fields = (over: Partial<PassFields> = {}): PassFields => ({
  kind: 'vehicle',
  name: 'Mu-Cl Vehicle U22 20 Ride',
  number: '1234567890123456789012',
  total: 20,
  remaining: 20,
  expires: '2027-02-20',
  order: '20261023-12345678',
  notes: '',
  photo: null,
  ...over,
});

let ids = 0;
const newId = () => `new-${++ids}`;

function car(): Pass {
  let p = createPass(fields(), T0, 'car', 'Mike');
  p = useRides(p, 1, at(60), 'Mike');
  p = useRides(p, 1, at(3000), 'Debbie');
  p = setRemaining(p, 15, at(4000), 'Mike');
  p = undoLast(useRides(p, 1, at(5000), 'Debbie'))!;
  return p;
}
const walkOn = (): Pass =>
  useRides(createPass(fields({ kind: 'passenger', name: 'Walk-ons', number: '9876543210987654321098', total: 10, remaining: 10, expires: null, order: '' }), T0, 'walk', 'Mike'), 3, at(90), 'Debbie');

/** What matters on the receiving phone: everything except the local id and when it arrived. */
const content = ({ id: _id, createdAt: _c, addedBy: _a, ...rest }: Pass) => rest;

describe('sync codes', () => {
  it('round-trips passes with their whole history', () => {
    const passes = [car(), walkOn()];
    const data = decodeSync(encodeSync(passes, 'Mike'), NOW, newId);
    expect(data).toMatchObject({ sender: 'Mike', index: 1, count: 1 });
    expect(data.passes.map(content)).toEqual(passes.map(content));
    expect(data.passes.map(remainingOf)).toEqual([15, 7]);
    expect(data.passes[0].createdAt).toBe(NOW.getTime());
    expect(data.passes[0].id).toMatch(/^new-/);
  });

  it('uses only characters that links and messages leave alone', () => {
    const awkward = createPass(fields({ name: 'Mom’s car (red) ~ #2 / “new”_x-y.z', order: 'A;B,C' }), T0, 'x', 'Mary-Jo O’Neil');
    const payload = encodeSync([useRides(awkward, 1, at(5), 'Mary-Jo O’Neil')], 'Mary-Jo O’Neil');
    expect(payload).toMatch(/^[A-Za-z0-9%~_.-]+$/);
    const back = decodeSync(payload, NOW, newId);
    expect(back.sender).toBe('Mary-Jo O’Neil');
    expect(back.passes[0]).toMatchObject({ name: 'Mom’s car (red) ~ #2 / “new”_x-y.z', order: 'A;B,C' });
    expect(back.passes[0].events[0].by).toBe('Mary-Jo O’Neil');
  });

  it('is compact: two passes fit one comfortable code', () => {
    expect(encodeSync([car(), walkOn()], 'Mike').length).toBeLessThan(300);
  });

  it('merges into an existing copy like any other', () => {
    const mine = useRides(createPass(fields(), T0, 'mine', 'Mike'), 1, at(60), 'Mike');
    const theirs = decodeSync(encodeSync([car()], 'Debbie'), NOW, newId).passes[0];
    const merged = mergePass(mine, theirs);
    expect(merged.changed).toBe(true);
    expect(remainingOf(merged.pass)).toBe(15);
    expect(merged.pass.id).toBe('mine');
    expect(merged.pass.events).toHaveLength(car().events.length);
  });

  it('finds a payload in a link or on its own, and ignores other text', () => {
    const payload = encodeSync([walkOn()], 'Mike');
    const url = syncUrl('https://example.com/wsf-pass-manager/#/pass/abc', payload);
    expect(url).toBe(`https://example.com/wsf-pass-manager/#sync=${payload}`);
    expect(extractPayload(url)).toBe(payload);
    expect(extractPayload(` ${payload}\n`)).toBe(payload);
    expect(extractPayload('1234567890123456789012')).toBeNull();
    expect(extractPayload('https://example.com/')).toBeNull();
    expect(extractPayload('WIFI:S:home;;')).toBeNull();
  });

  it('rejects damaged codes and codes from a newer version', () => {
    const payload = encodeSync([car()], 'Mike');
    expect(() => decodeSync(payload.slice(0, 40), NOW, newId)).toThrow(SyncError);
    expect(() => decodeSync(payload.replace('_v_', '_q_'), NOW, newId)).toThrow(SyncError);
    expect(() => decodeSync(payload.replace(/~Mike/, '~%E0%A4%A'), NOW, newId)).toThrow(SyncError);
    expect(() => decodeSync(payload.replace(/^1\./, '3.'), NOW, newId)).toThrow(/newer version/);
  });
});

describe('long histories', () => {
  function busy(): Pass {
    let p = createPass(fields({ total: 200, remaining: 200 }), T0, 'busy', 'Mike');
    for (let i = 1; i <= 120; i++) p = useRides(p, 1, at(i * 600), i % 2 ? 'Mike' : 'Debbie');
    return p;
  }

  it('summarizes the oldest events without changing the count', () => {
    const p = busy();
    const trimmed = trimEvents(p, 10);
    expect(trimmed.events).toHaveLength(11);
    expect(trimmed.events[0]).toMatchObject({ by: '', type: 'set', n: 90 });
    expect(remainingOf(trimmed)).toBe(remainingOf(p));
    expect(trimEvents(p, 500)).toBe(p);
    expect(remainingOf(trimEvents(p, 0))).toBe(80);
  });

  it('splits into several codes, each within the limit', () => {
    const chunks = syncChunks([busy(), car(), walkOn()], 'Mike');
    expect(chunks.length).toBe(2);
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(CHUNK_LIMIT);
    const read = chunks.map((c) => decodeSync(c, NOW, newId));
    expect(read.map((d) => [d.index, d.count])).toEqual([
      [1, 2],
      [2, 2],
    ]);
    const all = read.flatMap((d) => d.passes);
    expect(all.map((p) => p.name)).toEqual(['Mu-Cl Vehicle U22 20 Ride', 'Mu-Cl Vehicle U22 20 Ride', 'Walk-ons']);
    expect(all.map(remainingOf)).toEqual([80, 15, 7]);
  });

  it('gives the same count when a trimmed history is merged into a full one', () => {
    const full = busy();
    const sent = decodeSync(syncChunks([full], 'Mike')[0], NOW, newId).passes[0];
    expect(sent.events.length).toBeLessThan(full.events.length);
    expect(remainingOf(mergePass(full, sent).pass)).toBe(80);
  });

  it('keeps events from the same moment together when trimming', () => {
    // Mike and Debbie each tapped, on their own phones, in the same second; then the phones synced.
    const base = useRides(createPass(fields(), T0, 'x', 'Mike'), 1, at(1), 'Mike');
    let p = mergePass(useRides(base, 1, at(2), 'Mike'), useRides(base, 1, at(2), 'Debbie')).pass;
    p = useRides(p, 1, at(3), 'Mike');
    expect(p.events.map((e) => e.at)).toEqual([at(1), at(2), at(2), at(3)].map((d) => d.getTime()));
    const trimmed = trimEvents(p, 2); // would cut between the two same-second events
    expect(trimmed.events.map((e) => e.by)).toEqual(['', 'Mike']);
    expect(remainingOf(mergePass(p, trimmed).pass)).toBe(16);
    expect(remainingOf(mergePass(trimmed, p).pass)).toBe(16);
  });

  it('puts everything in one code when it fits', () => {
    expect(syncChunks([car(), walkOn()], 'Mike')).toHaveLength(1);
    expect(syncChunks([], 'Mike')).toEqual([]);
  });
});

describe('codes for other passes', () => {
  const PHOTO = 'A-_AAAAAAAAAAAAAAAAAAA';
  const zoo = (): Pass =>
    createPass(fields({ kind: 'other', name: 'Zoo', number: '', total: 0, remaining: 0, expires: null, order: '', notes: 'Family level\nGuests: 2', photo: PHOTO }), T0, 'zoo', 'Mike');

  it('ferry passes alone are still written the way older versions read', () => {
    expect(encodeSync([car(), walkOn()], 'Mike')).toMatch(/^1\.1\.1~/);
  });

  it('a pass that isn’t a ferry pass makes it a version 2 code, which round-trips', () => {
    const payload = encodeSync([car(), zoo()], 'Mike');
    expect(payload).toMatch(/^2\.1\.1~/);
    expect(payload).toMatch(/^[A-Za-z0-9%~_.-]+$/);
    const back = decodeSync(payload, NOW, newId);
    expect(back.passes.map(content)).toEqual([car(), zoo()].map(content));
    expect(back.passes[1]).toMatchObject({ kind: 'other', total: 0, notes: 'Family level\nGuests: 2', photo: PHOTO });
  });

  it('notes or a photo on a ferry pass also make it version 2', () => {
    const noted = { ...car(), notes: 'Kept in the glove box' };
    const payload = encodeSync([noted], 'Mike');
    expect(payload).toMatch(/^2\./);
    expect(decodeSync(payload, NOW, newId).passes[0].notes).toBe('Kept in the glove box');
  });

  it('refuses what a version doesn’t allow', () => {
    const v2 = encodeSync([zoo()], 'Mike');
    // An "other" pass can't be in a version 1 code, and a version 2 pass has all ten fields.
    expect(() => decodeSync(v2.replace(/^2\./, '1.'), NOW, newId)).toThrow(SyncError);
    expect(() => decodeSync(v2.replace(/_[^_]*$/, ''), NOW, newId)).toThrow(SyncError);
    expect(() => decodeSync(v2.replace(/_[^_]*$/, '_notanid'), NOW, newId)).toThrow(SyncError);
    // A ferry pass with no rides is still refused.
    expect(() => decodeSync(encodeSync([car()], 'Mike').replace(/_v_([^_]*)_20_/, '_v_$1_0_'), NOW, newId)).toThrow(SyncError);
  });
});
