import { describe, expect, it } from 'vitest';
import type { FamilyDevice } from './family/engine';
import { activity, activityOf, joinedText, members, memberSummary, stepText, stepWho } from './history';
import { createPass, history, setRemaining, undoLast, useRides, type Pass, type PassFields } from './passes';

const T0 = new Date('2026-12-03T18:00:00Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const ms = (minutes: number) => at(minutes).getTime();

const fields = (over: Partial<PassFields> = {}): PassFields => ({
  kind: 'vehicle',
  name: 'Car',
  number: '1234567890123456789012',
  total: 20,
  remaining: 20,
  expires: '2027-02-20',
  order: '',
  notes: '',
  photo: null,
  ...over,
});

const car = (by = 'Mike'): Pass => createPass(fields(), T0, 'car', by);
const walkOn = (by = 'Debbie'): Pass => createPass(fields({ kind: 'passenger', name: 'Walk-on', number: '9876543210987654321098', total: 10, remaining: 10 }), at(5), 'walk', by);
const zoo = (by = 'Debbie'): Pass => createPass(fields({ kind: 'other', name: 'Zoo', number: 'ZOO-1', total: 5, remaining: 5, expires: null }), at(8), 'zoo', by);

const phone = (over: Partial<FamilyDevice> = {}): FamilyDevice => ({ id: 'aaaaaaaaaaaa', name: 'Mike', createdAt: ms(1), lastSeenAt: ms(60), via: 'create', current: true, ...over });

/** The lines as short text, for comparing. */
const said = (passes: Pass[], phones: FamilyDevice[] | null = null, name: string | null = null): string[] =>
  activityOf(activity(passes, phones), name).map((a) => `${a.who ? `${a.who} ` : ''}${a.text}${a.pass ? ` [${a.pass.name}]` : ''}`);

describe('what an event says', () => {
  it('names rides on a ferry pass and uses on any other', () => {
    const [ride] = history(useRides(car(), 2, at(10), 'Mike'));
    expect(stepText(ride, 'vehicle')).toBe('used 2 rides');
    const [use] = history(useRides(zoo(), 1, at(10), 'Mike'));
    expect(stepText(use, 'other')).toBe('recorded 1 use');
  });

  it('says what a correction changed the count from, and marks what was undone', () => {
    const fixed = setRemaining(car(), 12, at(10), 'Debbie');
    expect(stepText(history(fixed)[0], 'vehicle')).toBe('set the count to 12 (was 20)');
    const undone = undoLast(useRides(car(), 1, at(10), 'Mike'))!;
    expect(stepText(history(undone)[0], 'vehicle')).toBe('used 1 ride · undone');
  });

  it('puts “Someone” to a ride with no name, and no name to a count that was carried over', () => {
    const ride = history(useRides(car(), 1, at(10), ''))[0];
    expect(stepWho(ride.event)).toBe('Someone');
    const carried = history(setRemaining(car(), 7, at(10), ''))[0];
    expect(stepWho(carried.event)).toBe('');
    expect(stepText(carried, 'vehicle')).toBe('Earlier history not transferred: 7 rides left');
  });
});

describe('the family’s history', () => {
  it('lists every pass’s rides and its adding, newest first, with the pass each belongs to', () => {
    const passes = [useRides(useRides(car(), 1, at(10), 'Mike'), 2, at(30), 'Debbie'), useRides(walkOn(), 3, at(20), 'Debbie')];
    expect(said(passes)).toEqual(['Debbie used 2 rides [Car]', 'Debbie used 3 rides [Walk-on]', 'Mike used 1 ride [Car]', 'Debbie added the pass [Walk-on]', 'Mike added the pass [Car]']);
    expect(activity(passes)[0]).toEqual({ at: ms(30), by: 'Debbie', who: 'Debbie', text: 'used 2 rides', pass: { id: 'car', name: 'Car' }, undone: false });
  });

  it('keeps an undone ride, marked', () => {
    const [undone] = activity([undoLast(useRides(car(), 1, at(10), 'Mike'))!]);
    expect(undone).toMatchObject({ text: 'used 1 ride · undone', undone: true });
  });

  it('says only “Pass added” for a pass nobody is named for, and nothing for one with no date', () => {
    expect(said([createPass(fields(), T0, 'car', '')])).toEqual(['Pass added [Car]']);
    expect(said([{ ...car(), createdAt: 0 }])).toEqual([]);
  });

  it('adds each phone joining, once the family’s phones are known', () => {
    const phones = [phone(), phone({ id: 'bbbbbbbbbbbb', name: 'Debbie', via: 'invite', createdAt: ms(40), current: false }), phone({ id: 'cccccccccccc', name: null, via: 'recovery', createdAt: ms(50), current: false })];
    expect(said([car()], phones)).toEqual(['A phone joined with the recovery code', 'Debbie joined with an invitation', 'Mike set up family sharing', 'Mike added the pass [Car]']);
    expect(joinedText({ via: 'create' })).toBe('set up family sharing');
  });

  it('shows one person’s part when asked for it', () => {
    const passes = [useRides(useRides(car(), 1, at(10), 'Mike'), 2, at(30), 'Debbie'), useRides(walkOn(), 3, at(20), '')];
    const phones = [phone(), phone({ id: 'bbbbbbbbbbbb', name: 'Debbie', via: 'invite', createdAt: ms(40), current: false })];
    expect(said(passes, phones, 'Debbie')).toEqual(['Debbie joined with an invitation', 'Debbie used 2 rides [Car]', 'Debbie added the pass [Walk-on]']);
    expect(said(passes, phones, 'Mike')).toEqual(['Mike used 1 ride [Car]', 'Mike set up family sharing', 'Mike added the pass [Car]']);
    // A ride with no name is nobody's: it shows only among everyone's.
    expect(said(passes, phones, 'Someone')).toEqual([]);
    expect(said(passes, phones)).toContain('Someone used 3 rides [Walk-on]');
  });

  it('never lists a ride as older than its pass being added, or its phone joining, a moment before', () => {
    // A ride's time is kept in whole seconds, rounded down; the others are not.
    const pass = useRides(createPass(fields(), new Date(T0.getTime() + 700), 'car', 'Mike'), 1, new Date(T0.getTime() + 900), 'Mike');
    expect(pass.events[0].at).toBeLessThan(pass.createdAt);
    const phones = [phone({ createdAt: T0.getTime() + 300 })];
    expect(said([pass], phones)).toEqual(['Mike used 1 ride [Car]', 'Mike added the pass [Car]', 'Mike set up family sharing']);
    // What is shown is still the time that was kept.
    expect(activity([pass])[0].at).toBe(T0.getTime());
  });

  it('keeps the order things were found in when they happened at the same moment', () => {
    const a = createPass(fields({ name: 'A' }), T0, 'a', 'Mike');
    const b = createPass(fields({ name: 'B', number: '2' }), T0, 'b', 'Mike');
    expect(said([a, b])).toEqual(['Mike added the pass [A]', 'Mike added the pass [B]']);
  });
});

describe('the family’s members', () => {
  const passes = (): Pass[] => [
    useRides(useRides(useRides(car(), 1, at(10), 'Mike'), 2, at(30), 'Debbie'), 1, at(40), 'Mike'),
    useRides(zoo(), 2, at(50), 'Debbie'),
    undoLast(useRides(walkOn('Sam'), 4, at(60), 'Mike'))!,
  ];

  it('lists the person using this phone first, then the others by name, with what each used', () => {
    const list = members({ passes: passes(), phones: null, known: [], user: 'Mike' });
    expect(list.map((m) => [m.name, m.you, m.rides, m.uses])).toEqual([
      ['Mike', true, 2, 0], // the undone 4 rides don't count
      ['Debbie', false, 2, 2],
      ['Sam', false, 0, 0], // only added a pass
    ]);
  });

  it('gives each person their phones, and gathers the phones nobody has named at the end', () => {
    const mine = phone();
    const hers = phone({ id: 'bbbbbbbbbbbb', name: 'Debbie', via: 'invite', current: false });
    const tablet = phone({ id: 'dddddddddddd', name: 'Debbie', via: 'invite', current: false });
    const unnamed = phone({ id: 'cccccccccccc', name: null, via: 'invite', current: false });
    const list = members({ passes: [], phones: [mine, hers, unnamed, tablet], known: [], user: 'Mike' });
    expect(list.map((m) => [m.name, m.phones.map((d) => d.id)])).toEqual([
      ['Mike', ['aaaaaaaaaaaa']],
      ['Debbie', ['bbbbbbbbbbbb', 'dddddddddddd']],
      ['', ['cccccccccccc']],
    ]);
    expect(list[2].you).toBe(false);
  });

  it('knows the family’s people before the phones are loaded, from what this phone has heard', () => {
    const list = members({ passes: [], phones: null, known: ['Debbie', 'Mike', ''], user: 'Mike' });
    expect(list.map((m) => m.name)).toEqual(['Mike', 'Debbie']);
    expect(list.every((m) => m.phones.length === 0)).toBe(true);
  });

  it('lists nobody on a phone with no name, no family and no passes', () => {
    expect(members({ passes: [], phones: null, known: [], user: '' })).toEqual([]);
  });

  it('sums up what a person used', () => {
    expect(memberSummary({ rides: 14, uses: 0 })).toBe('14 rides used');
    expect(memberSummary({ rides: 1, uses: 3 })).toBe('1 ride used · 3 uses recorded');
    expect(memberSummary({ rides: 0, uses: 1 })).toBe('1 use recorded');
    expect(memberSummary({ rides: 0, uses: 0 })).toBe('No rides recorded yet');
  });
});
