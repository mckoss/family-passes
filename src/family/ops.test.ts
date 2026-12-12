import { describe, expect, it } from 'vitest';
import { createPass, editPass, remainingOf, undoLast, useRides, type Pass, type PassFields } from '../passes';
import { utf8 } from './codec';
import { applyOp, diffOps, readOp, type FamilyState, type Op, type PassOp } from './ops';

const T0 = new Date('2026-12-03T18:00:00Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const CAR = '1234567890123456789012';
const WALK = '9876543210987654321098';

const fields = (over: Partial<PassFields> = {}): PassFields => ({
  kind: 'vehicle',
  name: 'Car',
  number: CAR,
  total: 20,
  remaining: 20,
  expires: '2027-02-20',
  order: '20261023-12345678',
  notes: '',
  photo: null,
  ...over,
});

/** A phone, as far as ops are concerned: its state, and how it stamps what it sends. */
interface Phone {
  state: FamilyState;
  dev: string;
  by: string;
  ids: number;
}

const phone = (by: string, dev: string, passes: Pass[] = []): Phone => ({
  state: { passes, shadow: {}, tombstones: {}, deviceNames: {} },
  dev,
  by,
  ids: 0,
});
const mikesPhone = (passes: Pass[] = []) => phone('Mike', '0123456789ab', passes);
const debbiesPhone = (passes: Pass[] = []) => phone('Debbie', 'ba9876543210', passes);

/** What the phone has to send, at `minutes`. Each op goes through JSON and `readOp`, as it would on its way to another phone. */
function send(p: Phone, minutes: number): Op[] {
  const { ops, shadow } = diffOps(p.state.passes, p.state.shadow, { at: at(minutes).getTime(), by: p.by, dev: p.dev });
  p.state = { ...p.state, shadow };
  return ops.map((op) => {
    const read = readOp(JSON.parse(JSON.stringify(op)));
    expect(read).toEqual(op);
    return read!;
  });
}

function receive(p: Phone, ops: Op[]): void {
  for (const op of ops) p.state = applyOp(p.state, op, () => `${p.by}-${++p.ids}`);
}

const change = (p: Phone, number: string, edit: (pass: Pass) => Pass): void => {
  p.state = { ...p.state, passes: p.state.passes.map((x) => (x.number === number ? edit(x) : x)) };
};
const remove = (p: Phone, number: string): void => {
  p.state = { ...p.state, passes: p.state.passes.filter((x) => x.number !== number) };
};
const pass = (p: Phone, number = CAR): Pass | undefined => p.state.passes.find((x) => x.number === number);
/** The passes without their local ids, in a fixed order: what two phones should agree on. */
const content = (p: Phone) => p.state.passes.map(({ id: _id, ...rest }) => rest).sort((a, b) => (a.number < b.number ? -1 : 1));

const car = () => createPass(fields(), T0, 'car', 'Mike');
const walkOn = () =>
  createPass(fields({ kind: 'passenger', name: 'Walk-on', number: WALK, total: 10, remaining: 7, expires: null, order: '' }), T0, 'walk', 'Mike');

describe('readOp', () => {
  const base = { v: 1, at: 1780000000000, by: 'Mike', dev: '0123456789ab' };
  const sharedPass = {
    number: CAR,
    kind: 'vehicle',
    name: 'Car',
    total: 20,
    expires: '2027-02-20',
    order: '',
    createdAt: 1780000000000,
    editedAt: 1780000000000,
    addedBy: 'Mike',
    events: [{ at: 1780000000000, by: 'Mike', type: 'use', n: 1 }],
  };
  const passOp = (over: Record<string, unknown> = {}) => ({ ...base, t: 'pass', pass: { ...sharedPass, ...over } });

  it('reads the three ops of the protocol', () => {
    expect(readOp(passOp())).toEqual(passOp());
    expect(readOp({ ...base, t: 'remove', number: CAR })).toEqual({ ...base, t: 'remove', number: CAR });
    expect(readOp({ ...base, t: 'device', by: 'Debbie' })).toEqual({ ...base, t: 'device', by: 'Debbie' });
    expect(readOp(passOp({ expires: null, addedBy: undefined, events: [] }))).toMatchObject({ pass: { expires: null, events: [] } });
    expect(readOp({ ...base, t: 'device', by: '' })).not.toBeNull(); // a phone whose person gave no name
  });

  it('reads an archived pass, and nothing but true as archived', () => {
    expect(readOp(passOp({ archived: true }))).toMatchObject({ pass: { archived: true } });
    expect(readOp(passOp({ archived: false }))).toBeNull();
    expect(readOp(passOp({ archived: 'yes' }))).toBeNull();
  });

  it('drops fields it doesn’t know, and puts events in time order', () => {
    const events = [
      { at: 9000, by: 'Mike', type: 'set', n: 12, undone: true, extra: 1 },
      { at: 5000, by: 'Debbie', type: 'use', n: 2 },
    ];
    const op = readOp({ ...passOp({ events, id: 'theirs', colour: 'red' }), extra: true }) as PassOp;
    expect(op).not.toHaveProperty('extra');
    expect(op.pass).not.toHaveProperty('id');
    expect(op.pass).not.toHaveProperty('colour');
    expect(op.pass.events).toEqual([
      { at: 5000, by: 'Debbie', type: 'use', n: 2 },
      { at: 9000, by: 'Mike', type: 'set', n: 12, undone: true },
    ]);
  });

  it('rejects another version, an unknown type, and anything that isn’t an op', () => {
    for (const bad of [null, 7, 'op', [], {}, { ...base, t: 'pass' }, { ...base, v: 2, t: 'device' }, { ...base, t: 'rename' }, { ...base }]) {
      expect(readOp(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('rejects a badly formed sender', () => {
    const bad: Record<string, unknown>[] = [
      { at: -1 },
      { at: 1.5 },
      { at: '1780000000000' },
      { by: 7 },
      { by: ' Mike' },
      { by: 'x'.repeat(25) },
      { dev: '0123456789AB' },
      { dev: '0123' },
      { dev: undefined },
    ];
    for (const over of bad) expect(readOp({ ...base, t: 'device', ...over }), JSON.stringify(over)).toBeNull();
  });

  it('rejects a pass outside what the app itself would store', () => {
    const bad: Record<string, unknown>[] = [
      { number: '' },
      { number: '1234 5678' },
      { number: '1'.repeat(300) },
      { number: 1234 },
      { kind: 'boat' },
      { name: '' },
      { name: ' Car' },
      { name: 'x'.repeat(200) },
      { total: 0 },
      { total: 1000 },
      { total: 9.5 },
      { expires: '2027-02-30' },
      { expires: '' },
      { order: 7 },
      { createdAt: -5 },
      { editedAt: null },
      { addedBy: 'Mary  Jo' },
      { events: 'none' },
      { events: [{ at: 1000, by: 'Mike', type: 'use' }] },
      { events: [{ at: 1000, by: 'Mike', type: 'use', n: 2.5 }] },
      { events: [{ at: 1000, by: 'Mike', type: 'refund', n: 1 }] },
      { events: [{ at: 1000, by: 'Mike', type: 'use', n: 1, undone: false }] },
      { events: [{ at: 1000, by: 7, type: 'use', n: 1 }] },
      {
        events: [
          { at: 1000, by: 'Mike', type: 'use', n: 1 },
          { at: 1000, by: 'Mike', type: 'use', n: 2 },
        ],
      },
    ];
    for (const over of bad) expect(readOp(passOp(over)), JSON.stringify(over)).toBeNull();
    expect(readOp({ ...base, t: 'remove', number: '12 34' })).toBeNull();
    expect(readOp({ ...base, t: 'remove' })).toBeNull();
  });
});

describe('diffOps', () => {
  it('sends a pass the channel doesn’t have whole, without its local id', () => {
    const mike = mikesPhone([useRides(car(), 1, at(5), 'Mike'), walkOn()]);
    const ops = send(mike, 10);
    expect(ops).toHaveLength(2);
    const { id: _id, ...whole } = pass(mike)!;
    expect(ops[0]).toEqual({ v: 1, t: 'pass', at: at(10).getTime(), by: 'Mike', dev: '0123456789ab', pass: whole });
    expect(ops[0]).not.toHaveProperty('pass.id');
    expect(mike.state.shadow[CAR]).toEqual({
      editedAt: T0.getTime(),
      createdAt: T0.getTime(),
      addedBy: 'Mike',
      events: { [`${at(5).getTime()}|Mike`]: 0 },
    });
  });

  it('sends nothing when nothing changed', () => {
    const mike = mikesPhone([car(), walkOn()]);
    send(mike, 10);
    const before = mike.state.shadow;
    expect(send(mike, 11)).toEqual([]);
    expect(mike.state.shadow).toEqual(before);
  });

  it('sends a changed pass with its details and only the new events', () => {
    const mike = mikesPhone([useRides(car(), 1, at(5), 'Mike')]);
    send(mike, 10);
    change(mike, CAR, (p) => useRides(p, 2, at(20), 'Mike'));
    const ops = send(mike, 21) as PassOp[];
    expect(ops).toHaveLength(1);
    expect(ops[0].pass).toMatchObject({ number: CAR, name: 'Car', total: 20, addedBy: 'Mike' });
    expect(ops[0].pass.events).toEqual([{ at: at(20).getTime(), by: 'Mike', type: 'use', n: 2 }]);
    expect(send(mike, 22)).toEqual([]); // never queued twice
  });

  it('sends edited details with no events', () => {
    const mike = mikesPhone([useRides(car(), 1, at(5), 'Mike')]);
    send(mike, 10);
    change(mike, CAR, (p) => editPass(p, fields({ name: 'Subaru', remaining: 19 }), at(30), 'Mike'));
    const ops = send(mike, 31) as PassOp[];
    expect(ops).toHaveLength(1);
    expect(ops[0].pass).toMatchObject({ name: 'Subaru', editedAt: at(30).getTime(), events: [] });
  });

  it('sends an undo as the event again, undone', () => {
    const mike = mikesPhone([useRides(car(), 1, at(5), 'Mike')]);
    send(mike, 10);
    change(mike, CAR, (p) => undoLast(p)!);
    const ops = send(mike, 11) as PassOp[];
    expect(ops[0].pass.events).toEqual([{ at: at(5).getTime(), by: 'Mike', type: 'use', n: 1, undone: true }]);
    expect(send(mike, 12)).toEqual([]);
  });

  it('says a pass was deleted, once', () => {
    const mike = mikesPhone([car(), walkOn()]);
    send(mike, 10);
    remove(mike, WALK);
    expect(send(mike, 40)).toEqual([{ v: 1, t: 'remove', at: at(40).getTime(), by: 'Mike', dev: '0123456789ab', number: WALK }]);
    expect(Object.keys(mike.state.shadow)).toEqual([CAR]);
    expect(send(mike, 41)).toEqual([]);
  });

  it('dates a deletion no earlier than the pass, on a phone whose clock is behind', () => {
    const mike = mikesPhone([car()]);
    const debbie = debbiesPhone();
    receive(debbie, send(mike, 10));
    remove(debbie, CAR);
    const removal = send(debbie, -30); // her clock says it is half an hour before Mike added it
    expect(removal).toMatchObject([{ t: 'remove', at: T0.getTime() }]);
    receive(mike, removal);
    expect(mike.state.passes).toEqual([]);
  });

  it('tells the family when this phone got the pass first', () => {
    const mike = mikesPhone([car()]);
    const debbie = debbiesPhone();
    receive(debbie, send(mike, 10));
    // Debbie restores a backup that has the pass from a day earlier, added by her.
    change(debbie, CAR, (p) => ({ ...p, createdAt: at(-1440).getTime(), addedBy: 'Debbie' }));
    const ops = send(debbie, 20) as PassOp[];
    expect(ops).toHaveLength(1);
    expect(ops[0].pass).toMatchObject({ createdAt: at(-1440).getTime(), addedBy: 'Debbie', events: [] });
    receive(mike, ops);
    expect(pass(mike)).toMatchObject({ createdAt: at(-1440).getTime(), addedBy: 'Debbie' });
    expect(send(mike, 21)).toEqual([]);
    expect(send(debbie, 21)).toEqual([]);
  });

  it('splits a long history into ops that each fit in an event', () => {
    let busy = createPass(fields({ total: 999, remaining: 999 }), T0, 'busy', 'Mike');
    for (let i = 1; i <= 400; i++) busy = useRides(busy, 1, at(i), i % 2 ? 'Mike' : 'Debbie');
    const mike = mikesPhone([busy]);
    const ops = send(mike, 500) as PassOp[];
    expect(ops.length).toBeGreaterThan(1);
    // 16 KB of base64url holds 12 KB, less the version byte, IV and tag.
    for (const op of ops) expect(utf8(JSON.stringify(op)).length).toBeLessThan(12_000);
    expect(ops.flatMap((op) => op.pass.events)).toEqual(busy.events);
    const debbie = debbiesPhone();
    receive(debbie, ops.reverse());
    expect(content(debbie)).toEqual(content(mike));
    expect(remainingOf(pass(debbie)!)).toBe(599);
  });

  it('copes with pass numbers that are also names of things every object has', () => {
    const odd = ['constructor', '__proto__', 'toString'];
    const mike = mikesPhone(odd.map((number, i) => createPass(fields({ number }), T0, `odd-${i}`, 'Mike')));
    const debbie = debbiesPhone();
    const ops = send(mike, 10);
    expect(ops).toHaveLength(3);
    expect(send(mike, 11)).toEqual([]);
    receive(debbie, ops);
    expect(content(debbie)).toEqual(content(mike));
    remove(mike, '__proto__');
    const removal = send(mike, 20);
    expect(removal).toMatchObject([{ t: 'remove', number: '__proto__' }]);
    receive(debbie, removal);
    receive(mike, removal);
    expect(debbie.state.passes.map((p) => p.number).sort()).toEqual(['constructor', 'toString']);
    expect(send(debbie, 21)).toEqual([]);
    // Through storage and back, as the engine keeps it.
    const stored: FamilyState = JSON.parse(JSON.stringify(mike.state));
    expect(diffOps(stored.passes, stored.shadow, { at: 0, by: 'Mike', dev: mike.dev }).ops).toEqual([]);
    expect(Object.keys(stored.tombstones)).toEqual(['__proto__']);
  });

  it('keeps a pass that can’t be shared to this phone, without deleting anything', () => {
    const mike = mikesPhone([car()]);
    send(mike, 10);
    mike.state.passes.push({ ...walkOn(), number: '7'.repeat(400) });
    change(mike, CAR, (p) => ({ ...p, name: 'x'.repeat(500), editedAt: at(20).getTime() }));
    expect(send(mike, 21)).toEqual([]);
    expect(Object.keys(mike.state.shadow)).toEqual([CAR]);
  });
});

describe('applyOp', () => {
  it('changes nothing when a phone’s own ops come back', () => {
    const mike = mikesPhone([useRides(car(), 1, at(5), 'Mike'), walkOn()]);
    const first = send(mike, 10);
    change(mike, CAR, (p) => undoLast(useRides(p, 1, at(12), 'Mike'))!);
    remove(mike, WALK);
    const second = send(mike, 20);
    expect(second.map((op) => op.t)).toEqual(['pass', 'remove']);
    // The deletion's own effect: its tombstone.
    receive(mike, second.slice(1));
    const before = mike.state;
    receive(mike, [...first, ...second, ...first]);
    expect(mike.state).toEqual(before);
    expect(mike.state.passes).toBe(before.passes);
    expect(mike.ids).toBe(0);
    expect(send(mike, 30)).toEqual([]);
  });

  it('adds a pass that is new to the phone, under an id of its own', () => {
    const mike = mikesPhone([useRides(car(), 3, at(5), 'Mike')]);
    const debbie = debbiesPhone();
    receive(debbie, send(mike, 10));
    expect(pass(debbie)).toMatchObject({ id: 'Debbie-1', name: 'Car', addedBy: 'Mike', createdAt: T0.getTime() });
    expect(remainingOf(pass(debbie)!)).toBe(17);
    expect(send(debbie, 11)).toEqual([]); // nothing to send back
  });

  it('brings two phones to the same passes, whatever order the ops arrive in', () => {
    const mike = mikesPhone([car()]);
    const debbie = debbiesPhone();
    receive(debbie, send(mike, 1));
    // Each records rides without the other knowing.
    change(mike, CAR, (p) => useRides(useRides(p, 1, at(10), 'Mike'), 1, at(30), 'Mike'));
    change(debbie, CAR, (p) => useRides(p, 2, at(20), 'Debbie'));
    const fromMike = send(mike, 40);
    change(mike, CAR, (p) => undoLast(p)!);
    const undo = send(mike, 41);
    const fromDebbie = send(debbie, 42);

    // A third phone gets everything backwards.
    const third = phone('Sam', 'cccccccccccc');
    receive(third, [...fromDebbie, ...undo, ...fromMike, ...send(mikesPhone([car()]), 1)]);
    receive(mike, fromDebbie);
    receive(debbie, [...undo, ...fromMike, ...undo]);

    expect(remainingOf(pass(mike)!)).toBe(17);
    expect(content(debbie)).toEqual(content(mike));
    expect(content(third)).toEqual(content(mike));
    for (const p of [mike, debbie, third]) expect(send(p, 50)).toEqual([]);
  });

  it('keeps both an edit and a ride made at the same time', () => {
    const mike = mikesPhone([car()]);
    const debbie = debbiesPhone();
    receive(debbie, send(mike, 1));
    change(mike, CAR, (p) => editPass(p, fields({ name: 'Subaru', expires: '2027-03-01' }), at(10), 'Mike'));
    change(debbie, CAR, (p) => useRides(p, 1, at(10), 'Debbie'));
    const fromMike = send(mike, 11);
    const fromDebbie = send(debbie, 11);
    receive(mike, fromDebbie);
    receive(debbie, fromMike);
    for (const p of [mike, debbie]) {
      expect(pass(p)).toMatchObject({ name: 'Subaru', expires: '2027-03-01' });
      expect(remainingOf(pass(p)!)).toBe(19);
    }
    expect(content(debbie)).toEqual(content(mike));
  });

  it('keeps an older edit from undoing a newer one', () => {
    const mike = mikesPhone([car()]);
    const debbie = debbiesPhone();
    receive(debbie, send(mike, 1));
    change(mike, CAR, (p) => editPass(p, fields({ name: 'Old name' }), at(10), 'Mike'));
    change(debbie, CAR, (p) => editPass(p, fields({ name: 'New name' }), at(20), 'Debbie'));
    const fromMike = send(mike, 30);
    const fromDebbie = send(debbie, 30);
    receive(mike, fromDebbie);
    receive(debbie, fromMike);
    expect(pass(mike)!.name).toBe('New name');
    expect(pass(debbie)!.name).toBe('New name');
    expect(send(debbie, 31)).toEqual([]);
  });

  it('deletes a pass everywhere, and ignores rides recorded on it meanwhile', () => {
    const mike = mikesPhone([car(), walkOn()]);
    const debbie = debbiesPhone();
    receive(debbie, send(mike, 1));
    change(debbie, CAR, (p) => useRides(p, 1, at(10), 'Debbie'));
    const ride = send(debbie, 11);
    remove(mike, CAR);
    const removal = send(mike, 12);
    receive(mike, removal);

    receive(mike, ride); // arrives after the deletion
    receive(debbie, removal);
    for (const p of [mike, debbie]) {
      expect(p.state.passes.map((x) => x.number)).toEqual([WALK]);
      expect(p.state.tombstones).toEqual({ [CAR]: at(12).getTime() });
      expect(send(p, 20)).toEqual([]);
    }
    // A phone that reads the whole history later ends up the same, in either order.
    const late = phone('Sam', 'cccccccccccc');
    receive(late, [...send(mikesPhone([car(), walkOn()]), 1), ...removal, ...ride]);
    expect(late.state.passes.map((x) => x.number)).toEqual([WALK]);
  });

  it('lets a deleted pass be added again later', () => {
    const mike = mikesPhone([useRides(car(), 5, at(2), 'Mike')]);
    const debbie = debbiesPhone();
    receive(debbie, send(mike, 3));
    remove(mike, CAR);
    const removal = send(mike, 10);
    receive(mike, removal);
    // Mike adds the same pass again: a new pass, with a later createdAt and a clean history.
    mike.state.passes.push(createPass(fields({ name: 'Car again' }), at(60), 'car-2', 'Mike'));
    const again = send(mike, 61);
    expect(again).toMatchObject([{ t: 'pass', pass: { name: 'Car again', createdAt: at(60).getTime(), events: [] } }]);

    receive(debbie, [...removal, ...again]);
    expect(pass(debbie)).toMatchObject({ name: 'Car again', createdAt: at(60).getTime() });
    expect(remainingOf(pass(debbie)!)).toBe(20);
    expect(pass(debbie)!.id).toBe('Debbie-2');

    // The deletion arriving again, or late, leaves the new pass alone, here and in the shadow.
    receive(debbie, removal);
    receive(mike, removal);
    expect(pass(debbie)!.name).toBe('Car again');
    expect(pass(mike)!.name).toBe('Car again');
    expect(send(mike, 70)).toEqual([]);
    expect(send(debbie, 70)).toEqual([]);
  });

  it('keeps the latest deletion time', () => {
    const mike = mikesPhone();
    const op = (minutes: number): Op => ({ v: 1, t: 'remove', at: at(minutes).getTime(), by: 'Mike', dev: mike.dev, number: CAR });
    receive(mike, [op(20), op(10)]);
    expect(mike.state.tombstones[CAR]).toBe(at(20).getTime());
    // A copy of the pass from before the deletion stays deleted; one from after it is accepted.
    const older = mikesPhone([{ ...car(), createdAt: at(15).getTime() }]);
    receive(mike, send(older, 30));
    expect(mike.state.passes).toEqual([]);
    expect(mike.state.shadow).toEqual({});
    const newer = mikesPhone([{ ...car(), createdAt: at(21).getTime() }]);
    receive(mike, send(newer, 30));
    expect(mike.state.passes).toHaveLength(1);
  });

  it('remembers who uses each device, the latest word winning', () => {
    const mike = mikesPhone();
    const says = (by: string, minutes: number): Op => ({ v: 1, t: 'device', at: at(minutes).getTime(), by, dev: 'ba9876543210' });
    receive(mike, [says('Debbie', 10), says('Deb', 5)]);
    expect(mike.state.deviceNames).toEqual({ ba9876543210: { name: 'Debbie', at: at(10).getTime() } });
    const before = mike.state;
    receive(mike, [says('Debbie', 10)]);
    expect(mike.state).toEqual(before);
    receive(mike, [says('Debs', 20)]);
    expect(mike.state.deviceNames.ba9876543210.name).toBe('Debs');
  });
});
