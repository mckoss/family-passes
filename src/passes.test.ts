import { describe, expect, it } from 'vitest';
import {
  canUndo,
  createPass,
  editPass,
  expiry,
  expiryText,
  firstAdded,
  formatNumber,
  history,
  isIsoDate,
  localDay,
  mergePass,
  mergePasses,
  normalizeNumber,
  purchaseDay,
  remainingOf,
  rides,
  setRemaining,
  sortPasses,
  undoLast,
  useRides,
  type Pass,
  type PassFields,
} from './passes';

const T0 = new Date('2026-12-03T18:00:00Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

const fields = (over: Partial<PassFields> = {}): PassFields => ({
  kind: 'vehicle',
  name: 'Car',
  number: '1234567890123456789012',
  total: 20,
  remaining: 20,
  expires: '2027-02-20',
  order: '',
  ...over,
});

const make = (over: Partial<PassFields> = {}): Pass => createPass(fields(over), T0, 'id-1', 'Mike');

describe('pass numbers', () => {
  it('removes white space only', () => {
    expect(normalizeNumber(' 1234 5678\t90\n')).toBe('1234567890');
    expect(normalizeNumber('AB-12 34')).toBe('AB-1234');
  });

  it('groups digits in fours for display', () => {
    expect(formatNumber('1234567890123456789012')).toBe('1234 5678 9012 3456 7890 12');
    expect(formatNumber('12345678')).toBe('1234 5678');
    expect(formatNumber('AB-1234')).toBe('AB-1234');
  });
});

describe('createPass', () => {
  it('cleans the fields', () => {
    const p = make({ name: '  ', number: ' 12 34 ', total: 0, expires: '2027-02-30', order: ' X1 ', remaining: 1 });
    expect(p).toMatchObject({ name: 'Vehicle pass', number: '1234', total: 1, expires: null, order: 'X1', events: [] });
    expect(p.createdAt).toBe(T0.getTime());
  });

  it('records who added the pass, when they have a name', () => {
    expect(make().addedBy).toBe('Mike');
    expect('addedBy' in createPass(fields(), T0, 'id-1', '')).toBe(false);
  });

  it('names an unnamed passenger pass', () => {
    expect(make({ kind: 'passenger', name: '' }).name).toBe('Passenger pass');
  });

  it('records a partly used pass as a starting count, with who entered it', () => {
    const p = make({ remaining: 14 });
    expect(remainingOf(p)).toBe(14);
    expect(p.events).toEqual([{ at: T0.getTime(), by: 'Mike', type: 'set', n: 14 }]);
  });
});

describe('counting rides', () => {
  it('uses rides and records who and when', () => {
    const p = useRides(make(), 1, at(5), 'Debbie');
    expect(remainingOf(p)).toBe(19);
    expect(p.events).toEqual([{ at: at(5).getTime(), by: 'Debbie', type: 'use', n: 1 }]);
  });

  it('records on whole seconds, and keeps two quick taps apart', () => {
    const tap = new Date(T0.getTime() + 250);
    const p = useRides(useRides(make(), 1, tap, 'Mike'), 1, tap, 'Mike');
    expect(p.events.map((e) => e.at)).toEqual([T0.getTime(), T0.getTime() + 1000]);
    expect(remainingOf(p)).toBe(18);
  });

  it('never goes below zero, and records what was actually deducted', () => {
    const p = useRides(make({ kind: 'passenger', total: 10, remaining: 2 }), 5, at(5), 'Mike');
    expect(remainingOf(p)).toBe(0);
    expect(p.events.at(-1)).toMatchObject({ type: 'use', n: 2 });
  });

  it('does nothing when there are no rides left', () => {
    const empty = make({ remaining: 0 });
    expect(useRides(empty, 1, at(5), 'Mike')).toBe(empty);
  });

  it('undoes the latest event, keeping it in the history', () => {
    const used = useRides(useRides(make(), 3, at(5), 'Mike'), 1, at(6), 'Debbie');
    const back = undoLast(used)!;
    expect(remainingOf(back)).toBe(17);
    expect(back.events.map((e) => !!e.undone)).toEqual([false, true]);
    const again = undoLast(back)!;
    expect(remainingOf(again)).toBe(20);
    expect(canUndo(again)).toBe(false);
    expect(undoLast(again)).toBeNull();
  });

  it('corrects the count, and undoes the correction', () => {
    const p = setRemaining(useRides(make(), 1, at(5), 'Mike'), 14, at(6), 'Mike');
    expect(remainingOf(p)).toBe(14);
    expect(history(p).at(-1)).toMatchObject({ before: 19, after: 14, event: { type: 'set', n: 14, by: 'Mike' } });
    expect(remainingOf(undoLast(p)!)).toBe(19);
  });

  it('ignores a correction to the same count', () => {
    const p = make();
    expect(setRemaining(p, 20, at(5), 'Mike')).toBe(p);
  });

  it('has nothing to undo on a new pass', () => {
    expect(undoLast(make())).toBeNull();
  });
});

describe('editPass', () => {
  it('records a changed count but not other edits', () => {
    const p = make();
    const renamed = editPass(p, fields({ name: 'Truck' }), at(5), 'Mike');
    expect(renamed).toMatchObject({ name: 'Truck', events: [], id: p.id, createdAt: p.createdAt, editedAt: at(5).getTime() });

    const recounted = editPass(p, fields({ remaining: 12 }), at(5), 'Debbie');
    expect(recounted.events).toEqual([{ at: at(5).getTime(), by: 'Debbie', type: 'set', n: 12 }]);
  });

  it('ends with the count in the form when the total changes too', () => {
    const p = editPass(make(), fields({ total: 10, remaining: 10 }), at(5), 'Mike');
    expect(remainingOf(p)).toBe(10);
    expect(p.events).toEqual([]);
    const q = editPass(make(), fields({ total: 10, remaining: 20 }), at(5), 'Mike');
    expect(remainingOf(q)).toBe(20);
  });
});

describe('merging two phones', () => {
  // Mike adds the pass and gives it to Debbie; then each records rides without the other knowing.
  const shared = useRides(make(), 1, at(1), 'Mike');
  const mikes = useRides(shared, 1, at(10), 'Mike');
  const debbies: Pass = { ...useRides(useRides(shared, 1, at(8), 'Debbie'), 1, at(20), 'Debbie'), id: 'debbie-id' };

  it('combines both histories into the same count on both phones', () => {
    const onMikes = mergePass(mikes, debbies);
    const onDebbies = mergePass(debbies, mikes);
    expect(onMikes.changed).toBe(true);
    expect(remainingOf(onMikes.pass)).toBe(16);
    expect(remainingOf(onDebbies.pass)).toBe(16);
    expect(onMikes.pass.events).toEqual(onDebbies.pass.events);
    expect(onMikes.pass.events.map((e) => e.by)).toEqual(['Mike', 'Debbie', 'Mike', 'Debbie']);
    expect(onMikes.pass.id).toBe('id-1'); // each phone keeps its own id
    expect(onDebbies.pass.id).toBe('debbie-id');
  });

  it('is unchanged by merging the same copy again', () => {
    const once = mergePass(mikes, debbies).pass;
    const twice = mergePass(once, debbies);
    expect(twice.changed).toBe(false);
    expect(twice.pass).toBe(once);
  });

  it('carries an undo to the other phone', () => {
    const undone = undoLast(debbies)!; // Debbie takes back her latest ride
    const merged = mergePass(mergePass(mikes, debbies).pass, undone);
    expect(merged.changed).toBe(true);
    expect(remainingOf(merged.pass)).toBe(17);
    // An undo is never reversed by an older copy.
    expect(remainingOf(mergePass(merged.pass, debbies).pass)).toBe(17);
  });

  it('applies a correction in time order, over rides recorded before it', () => {
    const corrected = setRemaining(mikes, 15, at(15), 'Mike'); // Mike checks WSF: 15 left
    const merged = mergePass(corrected, debbies).pass;
    // Debbie's ride at minute 8 came before the correction; her ride at minute 20 came after.
    expect(remainingOf(merged)).toBe(14);
  });

  it('takes details from whichever copy was edited last', () => {
    const renamed = editPass(debbies, fields({ name: 'Subaru', expires: '2027-03-01' }), at(30), 'Debbie');
    const merged = mergePass(mikes, renamed).pass;
    expect(merged).toMatchObject({ name: 'Subaru', expires: '2027-03-01', editedAt: at(30).getTime() });
    expect(mergePass(renamed, mikes).pass.name).toBe('Subaru');
  });

  it('counts the pass as added when, and by whom, it was first added', () => {
    // Debbie's phone got the pass half an hour after Mike added it.
    const later: Pass = { ...mikes, id: 'debbie-id', createdAt: at(30).getTime(), addedBy: 'Debbie' };
    const onDebbies = mergePass(later, mikes);
    expect(onDebbies.changed).toBe(true);
    expect(onDebbies.pass).toMatchObject({ id: 'debbie-id', createdAt: T0.getTime(), addedBy: 'Mike' });
    const onMikes = mergePass(mikes, later);
    expect(onMikes.changed).toBe(false);
    expect(onMikes.pass).toBe(mikes);
  });

  it('takes the name from the other copy when the earlier one has none', () => {
    const { addedBy: _none, ...unnamed } = mikes; // saved before names were recorded
    const later: Pass = { ...mikes, id: 'debbie-id', createdAt: at(30).getTime(), addedBy: 'Debbie' };
    expect(mergePass(unnamed, later)).toMatchObject({ changed: true, pass: { createdAt: T0.getTime(), addedBy: 'Debbie' } });
    expect(mergePass(later, unnamed)).toMatchObject({ changed: true, pass: { createdAt: T0.getTime(), addedBy: 'Debbie' } });
    const both = mergePass(unnamed, { ...unnamed, id: 'other' });
    expect(both.changed).toBe(false);
    expect('addedBy' in both.pass).toBe(false);
  });

  it('settles on one name for a pass added on two phones at the same moment', () => {
    const debbies2: Pass = { ...mikes, id: 'debbie-id', addedBy: 'Debbie' };
    expect(mergePass(mikes, debbies2).pass.addedBy).toBe('Debbie');
    expect(mergePass(debbies2, mikes).pass.addedBy).toBe('Debbie');
    expect(firstAdded({ createdAt: 5 }, { createdAt: 5, addedBy: 'Mike' })).toEqual({ createdAt: 5, addedBy: 'Mike' });
    expect(firstAdded({ createdAt: 5 }, { createdAt: 9 })).toEqual({ createdAt: 5, addedBy: '' });
  });

  it('merges lists by pass number, reporting what changed', () => {
    const walk = createPass(fields({ kind: 'passenger', name: 'Walk-on', number: '9999', total: 10, remaining: 10 }), T0, 'id-1', 'Debbie');
    const r = mergePasses([mikes], [debbies, walk]);
    expect(r).toMatchObject({ added: ['Walk-on'], updated: ['Car'], unchanged: 0 });
    expect(new Set(r.passes.map((p) => p.id)).size).toBe(2); // the clashing id was replaced
    expect(mergePasses(r.passes, [debbies, walk])).toMatchObject({ added: [], updated: [], unchanged: 2 });
  });
});

describe('expiry', () => {
  it('validates dates', () => {
    expect(isIsoDate('2027-02-20')).toBe(true);
    expect(isIsoDate('2027-02-30')).toBe(false);
    expect(isIsoDate('02/20/27')).toBe(false);
  });

  it('classifies by days left', () => {
    const p = { expires: '2027-02-20' };
    expect(expiry(p, '2026-12-03')).toEqual({ state: 'ok', days: 79 });
    expect(expiry(p, '2027-02-06')).toEqual({ state: 'soon', days: 14 });
    expect(expiry(p, '2027-02-20')).toEqual({ state: 'soon', days: 0 });
    expect(expiry(p, '2027-02-21')).toEqual({ state: 'expired', days: -1 });
    expect(expiry({ expires: null }, '2026-12-03')).toEqual({ state: 'unknown', days: null });
  });

  it('counts days across a daylight-saving change', () => {
    expect(expiry({ expires: '2027-03-20' }, '2027-03-10').days).toBe(10);
  });

  it('describes the days left', () => {
    expect(expiryText(12)).toBe('Expires in 12 days');
    expect(expiryText(1)).toBe('Expires tomorrow');
    expect(expiryText(0)).toBe('Expires today');
    expect(expiryText(-1)).toBe('Expired yesterday');
    expect(expiryText(-5)).toBe('Expired 5 days ago');
  });

  it('reads the purchase day from a WSF order number', () => {
    expect(purchaseDay('20261023-12345678')).toBe('2026-10-23');
    expect(purchaseDay('20260230-12345678')).toBeNull(); // not a real date
    expect(purchaseDay('2026102312345678')).toBeNull();
    expect(purchaseDay('X20261023-12345678')).toBeNull();
    expect(purchaseDay('')).toBeNull();
  });

  it('formats a local day', () => {
    expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
  });
});

describe('listing', () => {
  it('pluralizes rides', () => {
    expect(rides(1)).toBe('1 ride');
    expect(rides(0)).toBe('0 rides');
  });

  it('puts vehicle passes first, then oldest first', () => {
    const a = createPass(fields({ kind: 'passenger', number: '1' }), T0, 'a', 'Mike');
    const b = createPass(fields({ kind: 'vehicle', number: '2' }), at(5), 'b', 'Mike');
    const c = createPass(fields({ kind: 'passenger', number: '3' }), at(5), 'c', 'Mike');
    expect(sortPasses([c, a, b]).map((p) => p.id)).toEqual(['b', 'a', 'c']);
  });
});
