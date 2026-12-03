import { describe, expect, it } from 'vitest';
import {
  createPass,
  editPass,
  expiry,
  expiryText,
  formatNumber,
  isIsoDate,
  localDay,
  LOG_LIMIT,
  normalizeNumber,
  rides,
  setRemaining,
  sortPasses,
  undoLast,
  useRides,
  type Pass,
  type PassFields,
} from './passes';

const T0 = new Date('2026-12-03T18:00:00Z');
const T1 = new Date('2026-12-04T15:30:00Z');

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

const make = (over: Partial<PassFields> = {}): Pass => createPass(fields(over), T0, 'id-1');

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
    const p = make({ name: '  ', number: ' 12 34 ', total: 0, remaining: -3, expires: '2027-02-30', order: ' X1 ' });
    expect(p).toMatchObject({ name: 'Vehicle pass', number: '1234', total: 1, remaining: 0, expires: null, order: 'X1' });
    expect(p.log).toEqual([]);
    expect(p.createdAt).toBe(T0.toISOString());
  });

  it('names an unnamed passenger pass', () => {
    expect(make({ kind: 'passenger', name: '' }).name).toBe('Passenger pass');
  });
});

describe('counting rides', () => {
  it('uses rides and logs them', () => {
    const p = useRides(make(), 1, T1);
    expect(p.remaining).toBe(19);
    expect(p.log).toEqual([{ at: T1.toISOString(), type: 'use', count: 1 }]);
    expect(p.updatedAt).toBe(T1.toISOString());
  });

  it('never goes below zero, and logs what was actually deducted', () => {
    const p = useRides(make({ kind: 'passenger', total: 10, remaining: 2 }), 5, T1);
    expect(p.remaining).toBe(0);
    expect(p.log.at(-1)).toMatchObject({ type: 'use', count: 2 });
  });

  it('does nothing when there are no rides left', () => {
    const empty = make({ remaining: 0 });
    expect(useRides(empty, 1, T1)).toBe(empty);
  });

  it('undoes a use', () => {
    const start = make();
    const back = undoLast(useRides(start, 3, T1), T1)!;
    expect(back.remaining).toBe(20);
    expect(back.log).toEqual([]);
  });

  it('corrects the count, and undoes the correction', () => {
    const p = setRemaining(useRides(make(), 1, T1), 14, T1);
    expect(p.remaining).toBe(14);
    expect(p.log.at(-1)).toEqual({ at: T1.toISOString(), type: 'set', from: 19, to: 14 });
    expect(undoLast(p, T1)!.remaining).toBe(19);
  });

  it('ignores a correction to the same count', () => {
    const p = make();
    expect(setRemaining(p, 20, T1)).toBe(p);
  });

  it('has nothing to undo on a new pass', () => {
    expect(undoLast(make(), T1)).toBeNull();
  });

  it('bounds the log', () => {
    let p = make({ total: 999, remaining: 999 });
    for (let i = 0; i < LOG_LIMIT + 20; i++) p = useRides(p, 1, T1);
    expect(p.log).toHaveLength(LOG_LIMIT);
    expect(p.remaining).toBe(999 - LOG_LIMIT - 20);
  });
});

describe('editPass', () => {
  it('logs a changed count but not other edits', () => {
    const p = make();
    const renamed = editPass(p, fields({ name: 'Truck' }), T1);
    expect(renamed.name).toBe('Truck');
    expect(renamed.log).toEqual([]);
    expect(renamed.id).toBe(p.id);
    expect(renamed.createdAt).toBe(p.createdAt);

    const recounted = editPass(p, fields({ remaining: 12 }), T1);
    expect(recounted.log).toEqual([{ at: T1.toISOString(), type: 'set', from: 20, to: 12 }]);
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
    const a = createPass(fields({ kind: 'passenger', number: '1' }), T0, 'a');
    const b = createPass(fields({ kind: 'vehicle', number: '2' }), T1, 'b');
    const c = createPass(fields({ kind: 'passenger', number: '3' }), T1, 'c');
    expect(sortPasses([c, a, b]).map((p) => p.id)).toEqual(['b', 'a', 'c']);
  });
});
