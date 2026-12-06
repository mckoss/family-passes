import { beforeEach, describe, expect, it } from 'vitest';
import { createPass, editPass, remainingOf, undoLast, useRides, type Pass, type PassFields } from '../passes';
import { familyApi, type Session } from './api';
import { deriveKeys, encryptOp, newEventId, newFamilyKey } from './crypto';
import { FAMILY_STORAGE_KEY, FamilyEngine, FamilyError, parseFamilyLink } from './engine';
import { FakeServer, type FakeClient } from './fakeserver';

const CAR = '1234567890123456789012';
const WALK = '9876543210987654321098';
const TRUCK = '5555666677778888999900';
const APP = 'https://passes.example/app/';

class MemoryStorage {
  readonly data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}

let clock: number;
let server: FakeServer;
/** Move the clock on, as time passes between one tap and the next. */
const tick = (minutes = 1): Date => new Date((clock += minutes * 60_000));

beforeEach(() => {
  clock = Date.parse('2026-12-03T18:00:00Z');
  server = new FakeServer(() => clock);
});

/** A phone: the app's side of the engine, with its own storage, passes and connection. */
interface Phone {
  name: string;
  passes: Pass[];
  storage: MemoryStorage;
  client: FakeClient;
  engine: FamilyEngine;
  /** How often the engine handed over merged passes, and said something changed. */
  merges: number;
  changes: number;
  /** The app's storage is full: it can't keep the passes it is handed. */
  full: boolean;
  /** What the app does once it has saved passes it was handed. */
  afterMerge: () => void;
  /** Start the app again: a new engine over the same storage. */
  restart(): void;
  /** The photos kept on the phone, by ID. */
  photos: Map<string, Uint8Array>;
}

function makePhone(name: string, passes: Pass[] = [], fetchFn?: (inner: typeof fetch) => typeof fetch): Phone {
  let ids = 0;
  const client = server.client();
  const phone: Phone = {
    name,
    passes,
    storage: new MemoryStorage(),
    client,
    engine: undefined as unknown as FamilyEngine,
    merges: 0,
    changes: 0,
    full: false,
    afterMerge: () => {},
    photos: new Map(),
    restart() {
      phone.engine = new FamilyEngine({
        fetch: fetchFn ? fetchFn(client.fetch) : client.fetch,
        storage: phone.storage,
        now: () => clock,
        apiBase: '',
        appUrl: () => APP,
        getPasses: () => phone.passes,
        setPasses: (next) => {
          if (phone.full) return;
          phone.passes = next;
          phone.merges++;
          phone.afterMerge();
        },
        getUser: () => phone.name,
        newId: () => `${name}-${++ids}`,
        onChange: () => phone.changes++,
        photos: {
          list: async () => [...phone.photos.keys()],
          get: async (id) => phone.photos.get(id) ?? null,
          put: async (id, bytes) => void phone.photos.set(id, bytes),
        },
      });
    },
  };
  phone.restart();
  return phone;
}

const fields = (over: Partial<PassFields> = {}): PassFields => ({
  kind: 'vehicle',
  name: 'Red car',
  number: CAR,
  total: 20,
  remaining: 20,
  expires: '2027-02-20',
  order: '20261023-12345678',
  notes: '',
  photo: null,
  ...over,
});
const car = (by = 'Mike Q') => createPass(fields(), tick(), 'car', by);
const walkOn = (by = 'Mike Q') =>
  createPass(fields({ kind: 'passenger', name: 'Walk-on', number: WALK, total: 10, remaining: 10, expires: null, order: '' }), tick(), 'walk', by);
const truck = (by = 'Deb B') => createPass(fields({ name: 'Old truck', number: TRUCK }), tick(), 'truck', by);

/** What the app does: change the passes, save them, tell the engine. */
function act(p: Phone, change: (passes: Pass[]) => Pass[]): void {
  p.passes = change(p.passes);
  p.engine.localChanged();
}
const onPass = (number: string, edit: (pass: Pass) => Pass) => (passes: Pass[]) => passes.map((x) => (x.number === number ? edit(x) : x));
const ride = (p: Phone, number = CAR, count = 1) => act(p, onPass(number, (x) => useRides(x, count, tick(), p.name)));
const add = (p: Phone, pass: Pass) => act(p, (passes) => [...passes, pass]);
const drop = (p: Phone, number: string) => act(p, (passes) => passes.filter((x) => x.number !== number));

/** Let every phone send and fetch until they have all seen everything. */
async function settle(...phones: Phone[]): Promise<void> {
  for (let round = 0; round < 2; round++) {
    for (const p of phones) await p.engine.sync();
  }
}

const find = (p: Phone, number = CAR) => p.passes.find((x) => x.number === number);
const left = (p: Phone, number = CAR) => remainingOf(find(p, number)!);
/** The passes without their local ids, in a fixed order: what the phones should agree on. */
const content = (p: Phone) => p.passes.map(({ id: _id, ...rest }) => rest).sort((a, b) => (a.number < b.number ? -1 : 1));
const stored = (p: Phone) => JSON.parse(p.storage.getItem(FAMILY_STORAGE_KEY) ?? 'null');
const sessionOf = (p: Phone): Session => ({ channel: stored(p).channel, token: stored(p).token });
/** How many events the family's channel holds: an upload of nothing answers with the latest seq. */
async function eventCount(p: Phone): Promise<number> {
  return (await familyApi(server.fetch, '').postEvents(sessionOf(p), [])).seq;
}

/** The error an action fails with. */
async function failure(action: Promise<unknown>): Promise<FamilyError> {
  const err = await action.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(FamilyError);
  return err as FamilyError;
}

/** Mike starts a family; Debbie joins it by invitation. */
async function family(mikesPasses: Pass[] = [car()], debbiesPasses: Pass[] = []): Promise<{ mike: Phone; debbie: Phone }> {
  const mike = makePhone('Mike Q', mikesPasses);
  const debbie = makePhone('Deb B', debbiesPasses);
  await mike.engine.create();
  const { payload } = await mike.engine.invite();
  await debbie.engine.join(payload);
  await settle(mike, debbie);
  return { mike, debbie };
}

describe('family links', () => {
  const key = 'k'.repeat(43);
  const code = 'c'.repeat(22);

  it('finds an invitation or a recovery code in a link, or on its own', () => {
    expect(parseFamilyLink(`${APP}#join=${key}.${code}`)).toEqual({ kind: 'join', payload: `${key}.${code}` });
    expect(parseFamilyLink(`  https://passes.example/#recover=${key}.${code}\n`)).toEqual({ kind: 'recover', payload: `${key}.${code}` });
    expect(parseFamilyLink(` ${key}.${code} `)).toEqual({ kind: 'join', payload: `${key}.${code}` });
  });

  it('ignores everything else', () => {
    const not = [
      '',
      'hello',
      CAR,
      APP,
      `${APP}#sync=1.1.1~Mike~1234_v_Car_20__0_`,
      `${APP}#join=`,
      `${APP}#join=${key}`,
      `${APP}#join=${key}.${code}x`,
      `${APP}#join=${key}.${'*'.repeat(22)}`,
      `${key.slice(1)}.${code}`,
      `${key}.${code}.${code}`,
      `${key} ${code}`,
    ];
    for (const text of not) expect(parseFamilyLink(text), text).toBeNull();
  });
});

describe('starting and joining a family', () => {
  it('is in no family to begin with, and does nothing then', async () => {
    const mike = makePhone('Mike Q', [car()]);
    expect(mike.engine.status()).toEqual({ state: 'none', syncing: false, lastSyncAt: null, pending: 0, error: null });
    mike.engine.localChanged();
    await mike.engine.sync();
    await mike.engine.leave();
    mike.engine.dismissRemoved();
    expect(server.log).toEqual([]);
    expect(mike.storage.data.size).toBe(0);
    expect((await failure(mike.engine.invite())).code).toBe('not_in_family');
    expect((await failure(mike.engine.devices())).code).toBe('not_in_family');
  });

  it('shares one phone’s passes with a phone that joins', async () => {
    const mike = makePhone('Mike Q', [useRides(car(), 2, tick(), 'Mike Q'), walkOn()]);
    const debbie = makePhone('Deb B');
    await mike.engine.create();
    expect(mike.engine.status()).toEqual({ state: 'active', syncing: false, lastSyncAt: clock, pending: 0, error: null });

    const invite = await mike.engine.invite();
    expect(invite.link).toBe(`${APP}#join=${invite.payload}`);
    expect(invite.expiresAt).toBe(clock + 24 * 60 * 60_000);
    expect(parseFamilyLink(invite.link)).toEqual({ kind: 'join', payload: invite.payload });

    expect(await debbie.engine.join(invite.payload)).toBe('invite');
    expect(debbie.engine.status()).toMatchObject({ state: 'active', pending: 0, error: null, lastSyncAt: clock });
    expect(content(debbie)).toEqual(content(mike));
    expect(left(debbie)).toBe(18);
    expect(debbie.passes.map((p) => p.id).sort()).toEqual(['Deb B-1', 'Deb B-2']); // ids of her phone's own making
    expect(debbie.passes.map((p) => p.addedBy)).toEqual(['Mike Q', 'Mike Q']);
    expect(mike.merges).toBe(0); // nothing came back to change Mike's
  });

  it('knows the names of the family’s people without asking the server', async () => {
    const mike = makePhone('Mike Q', [car()]);
    expect(mike.engine.people()).toEqual([]); // not in a family
    const { mike: m, debbie } = await family();
    await settle(m, debbie);
    const before = server.log.length;
    expect(m.engine.people().sort()).toEqual(['Deb B', 'Mike Q']);
    expect(debbie.engine.people().sort()).toEqual(['Deb B', 'Mike Q']);
    expect(server.log.length).toBe(before);
  });

  it('carries a pass added later, on either phone, to the other', async () => {
    const { mike, debbie } = await family();
    add(debbie, truck());
    add(mike, walkOn());
    await settle(mike, debbie);
    expect(mike.passes.map((p) => p.number).sort()).toEqual([CAR, TRUCK, WALK].sort());
    expect(content(debbie)).toEqual(content(mike));
    expect(find(mike, TRUCK)!.addedBy).toBe('Deb B');
    expect(find(debbie, WALK)!.addedBy).toBe('Mike Q');
    for (const p of [mike, debbie]) expect(p.engine.status()).toMatchObject({ pending: 0, error: null });
  });

  it('adds a joining phone’s own passes to the family', async () => {
    // Both already had the car, from a sync code, and each recorded rides on it since.
    const original = car();
    const mikes = useRides(original, 1, tick(), 'Mike Q');
    const debbies = { ...useRides(original, 2, tick(), 'Deb B'), id: 'her-car' };
    const { mike, debbie } = await family([mikes], [debbies, truck()]);
    expect(mike.passes.map((p) => p.number).sort()).toEqual([CAR, TRUCK].sort());
    expect(content(debbie)).toEqual(content(mike));
    expect(left(mike)).toBe(17);
    expect(find(debbie)!.id).toBe('her-car');
    expect(find(mike, TRUCK)!.addedBy).toBe('Deb B');
  });

  it('accepts a whole link, and says no to a second family', async () => {
    const { mike, debbie } = await family();
    const sam = makePhone('Sam');
    expect(await sam.engine.join((await mike.engine.invite()).link)).toBe('invite');
    expect(content(sam)).toEqual(content(mike));

    const other = makePhone('Pat', []);
    await other.engine.create();
    const invite = await other.engine.invite();
    const err = await failure(debbie.engine.join(invite.payload));
    expect(err).toMatchObject({ code: 'in_family', message: 'This phone is already in a family' });
    expect((await failure(debbie.engine.create())).code).toBe('in_family');
    expect(content(debbie)).toEqual(content(mike));
  });

  it('turns down text that isn’t an invitation, and invitations that don’t work', async () => {
    const { mike } = await family();
    const sam = makePhone('Sam');
    expect((await failure(sam.engine.join('hello'))).code).toBe('bad_link');
    expect((await failure(sam.engine.join(`${APP}#sync=1.1.1~Mike~x`))).code).toBe('bad_link');

    const { payload } = await mike.engine.invite();
    const [key, code] = payload.split('.');
    const wrongCode = `${key}.${code.slice(0, -1)}${code.endsWith('A') ? 'B' : 'A'}`;
    const refused = await failure(sam.engine.join(wrongCode));
    expect(refused).toMatchObject({ code: 'invalid_invite', message: 'That invitation has expired or was already used' });
    expect((await failure(sam.engine.join(`${newFamilyKey()}.${code}`))).code).toBe('not_found');

    tick(24 * 60 + 1); // invitations last 24 hours
    expect((await failure(sam.engine.join(payload))).code).toBe('invalid_invite');
    expect(sam.engine.status().state).toBe('none');
    expect(sam.storage.data.size).toBe(0);

    sam.client.offline = true;
    const unreachable = await failure(sam.engine.join((await mike.engine.invite()).payload));
    expect(unreachable).toMatchObject({ code: 'network', message: 'Couldn’t reach the server' });
    expect((await failure(sam.engine.create())).code).toBe('network');
    server.rateLimitNext = 60;
    sam.client.offline = false;
    expect((await failure(sam.engine.create())).code).toBe('rate_limited');
  });

  it('says when the family has all the phones it can have', async () => {
    const mike = makePhone('Mike Q');
    await mike.engine.create();
    const { code } = await mike.engine.createRecovery();
    for (let i = 2; i <= 20; i++) await makePhone(`Phone ${i}`).engine.join(code);
    const err = await failure(makePhone('Phone 21').engine.join(code));
    expect(err).toMatchObject({ code: 'too_many_devices', message: 'This family has as many phones as it can have' });
    expect(await mike.engine.devices()).toHaveLength(20);
  });

  it('is in the family even if the connection drops right after joining', async () => {
    let cut = false;
    const cutAfterJoining = (inner: typeof fetch): typeof fetch => async (input, init) => {
      if (cut) throw new TypeError('Failed to fetch');
      const res = await inner(input, init);
      cut = String(input).endsWith('/join');
      return res;
    };
    const mike = makePhone('Mike Q', [car()]);
    const debbie = makePhone('Deb B', [truck()], cutAfterJoining);
    await mike.engine.create();
    expect(await debbie.engine.join((await mike.engine.invite()).payload)).toBe('invite');
    expect(debbie.engine.status()).toMatchObject({ state: 'active', lastSyncAt: null, error: 'Couldn’t reach the server' });
    expect(debbie.passes.map((p) => p.number)).toEqual([TRUCK]);

    cut = false;
    await settle(debbie, mike);
    expect(debbie.engine.status()).toMatchObject({ pending: 0, error: null });
    expect(mike.passes.map((p) => p.number).sort()).toEqual([CAR, TRUCK].sort());
    expect(content(debbie)).toEqual(content(mike));
  });

  it('lists the family’s phones with the names of who uses them', async () => {
    const { mike, debbie } = await family();
    const devices = await mike.engine.devices();
    expect(devices.map((d) => [d.name, d.via, d.current])).toEqual([
      ['Mike Q', 'create', true],
      ['Deb B', 'invite', false],
    ]);
    expect(devices[0].id).toMatch(/^[0-9a-f]{12}$/);
    expect(devices[1].createdAt).toBe(clock);

    // Debbie changes the name on her phone: the next change the app reports carries it.
    debbie.name = 'Debbie B';
    debbie.engine.localChanged();
    await settle(debbie, mike);
    expect((await mike.engine.devices()).map((d) => d.name)).toEqual(['Mike Q', 'Debbie B']);
    expect((await debbie.engine.devices()).map((d) => [d.name, d.current])).toEqual([
      ['Mike Q', false],
      ['Debbie B', true],
    ]);
  });
});

describe('keeping phones in step', () => {
  it('brings rides recorded offline on both phones to the same count', async () => {
    const { mike, debbie } = await family();
    mike.client.offline = true;
    debbie.client.offline = true;
    ride(mike);
    await mike.engine.sync();
    ride(mike, CAR, 2);
    ride(debbie);
    await settle(mike, debbie);
    expect([left(mike), left(debbie)]).toEqual([17, 19]);
    expect(mike.engine.status()).toMatchObject({ state: 'active', pending: 2, error: 'Couldn’t reach the server' });

    mike.client.offline = false;
    debbie.client.offline = false;
    await settle(mike, debbie);
    expect([left(mike), left(debbie)]).toEqual([16, 16]);
    expect(content(debbie)).toEqual(content(mike));
    expect(mike.engine.status()).toMatchObject({ pending: 0, error: null, lastSyncAt: clock });
  });

  it('carries an undo to the other phone', async () => {
    const { mike, debbie } = await family();
    ride(debbie, CAR, 3);
    await settle(debbie, mike);
    expect(left(mike)).toBe(17);
    act(debbie, onPass(CAR, (p) => undoLast(p)!));
    await settle(debbie, mike);
    expect(left(mike)).toBe(20);
    expect(find(mike)!.events).toEqual(find(debbie)!.events);
    expect(find(mike)!.events[0].undone).toBe(true);
  });

  it('keeps both an edit and a ride made at the same time', async () => {
    const { mike, debbie } = await family();
    act(mike, onPass(CAR, (p) => editPass(p, fields({ name: 'Blue car', expires: '2027-06-30' }), tick(), 'Mike Q')));
    ride(debbie);
    await settle(mike, debbie);
    for (const p of [mike, debbie]) {
      expect(find(p)).toMatchObject({ name: 'Blue car', expires: '2027-06-30' });
      expect(left(p)).toBe(19);
    }
    expect(content(debbie)).toEqual(content(mike));
  });

  it('deletes a pass on every phone, and lets it be added again later', async () => {
    const { mike, debbie } = await family([car(), walkOn()]);
    ride(debbie, CAR, 4);
    await settle(debbie, mike);
    drop(mike, CAR);
    await settle(mike, debbie);
    expect(debbie.passes.map((p) => p.number)).toEqual([WALK]);
    expect(mike.passes.map((p) => p.number)).toEqual([WALK]);

    // Debbie buys a refill of the same pass and adds it again.
    add(debbie, createPass(fields({ name: 'Car, refilled' }), tick(), 'refill', 'Deb B'));
    await settle(debbie, mike);
    expect(find(mike)).toMatchObject({ name: 'Car, refilled', addedBy: 'Deb B' });
    expect(left(mike)).toBe(20);
    expect(content(debbie)).toEqual(content(mike));

    // A phone that joins now reads the whole history, and ends up the same.
    const sam = makePhone('Sam');
    await sam.engine.join((await mike.engine.invite()).payload);
    expect(content(sam)).toEqual(content(mike));
  });

  it('ignores a ride recorded elsewhere on a pass that was deleted meanwhile', async () => {
    const { mike, debbie } = await family([car(), walkOn()]);
    server.pageSize = 1; // so that anything brought back, however briefly, would reach the app
    ride(debbie);
    await debbie.engine.sync();
    const merges = mike.merges;
    drop(mike, CAR); // before his phone has heard of her ride
    await settle(mike, debbie);
    expect(mike.passes.map((p) => p.number)).toEqual([WALK]);
    expect(debbie.passes.map((p) => p.number)).toEqual([WALK]);
    expect(mike.merges).toBe(merges); // the pass never flickered back on Mike's phone
    for (const p of [mike, debbie]) expect(p.engine.status()).toMatchObject({ pending: 0, error: null });
  });

  it('shares a deleted pass again when it is put back from a backup', async () => {
    const { mike, debbie } = await family();
    const backup = find(mike)!;
    drop(mike, CAR);
    await settle(mike, debbie);
    expect(debbie.passes).toEqual([]);
    tick(60);
    add(mike, backup); // carries its old date, from before the deletion
    await settle(mike, debbie);
    expect(find(mike)!.createdAt).toBeGreaterThan(backup.createdAt);
    expect(content(debbie)).toEqual(content(mike));
    expect(debbie.passes).toHaveLength(1);
  });

  it('reads a long history page by page', async () => {
    const { mike, debbie } = await family([car(), walkOn()]);
    server.pageSize = 3;
    for (let i = 0; i < 8; i++) {
      ride(mike);
      await mike.engine.sync();
    }
    ride(mike, WALK, 2);
    await settle(mike, debbie);
    expect(await eventCount(mike)).toBeGreaterThan(9);
    expect([left(debbie), left(debbie, WALK)]).toEqual([12, 8]);
    expect(content(debbie)).toEqual(content(mike));
    expect(stored(debbie).cursor).toBe(stored(mike).cursor);

    const sam = makePhone('Sam');
    await sam.engine.join((await mike.engine.invite()).payload);
    expect(content(sam)).toEqual(content(mike));
  });

  it('sends a big backlog in several uploads', async () => {
    const { mike, debbie } = await family([]);
    mike.client.offline = true;
    for (let i = 0; i < 230; i++) add(mike, createPass(fields({ number: `77${i}`, name: `Pass ${i}` }), tick(), `p${i}`, 'Mike Q'));
    await mike.engine.sync();
    expect(mike.engine.status().pending).toBe(230);
    mike.client.offline = false;
    const before = server.log.length;
    await settle(mike, debbie);
    const uploads = server.log.slice(before).filter((r) => r.method === 'POST' && r.url.endsWith('/events'));
    expect(uploads.map((r) => JSON.parse(r.body!).events.length)).toEqual([200, 30]);
    expect(debbie.passes).toHaveLength(230);
    expect(mike.engine.status().pending).toBe(0);
  });

  it('merges with a ride recorded while a sync was in the air', async () => {
    let hold: Promise<void> | null = null;
    const slow = (inner: typeof fetch): typeof fetch => async (input, init) => {
      if (hold && String(input).includes('/events?')) await hold;
      return inner(input, init);
    };
    const mike = makePhone('Mike Q', [car()]);
    const debbie = makePhone('Deb B', [], slow);
    await mike.engine.create();
    await debbie.engine.join((await mike.engine.invite()).payload);
    ride(mike, CAR, 2);
    await mike.engine.sync();

    let release = () => {};
    hold = new Promise((resolve) => (release = resolve));
    const syncing = debbie.engine.sync();
    expect(debbie.engine.status().syncing).toBe(true);
    ride(debbie); // while her phone waits for the server
    hold = null;
    release();
    await syncing;
    await settle(debbie, mike);
    expect([left(mike), left(debbie)]).toEqual([17, 17]);
    expect(debbie.engine.status()).toMatchObject({ syncing: false, pending: 0 });
  });

  it('runs one sync at a time, going round again when asked during one', async () => {
    let active = 0;
    let most = 0;
    const counting = (inner: typeof fetch): typeof fetch => async (input, init) => {
      most = Math.max(most, ++active);
      try {
        return await inner(input, init);
      } finally {
        active--;
      }
    };
    const mike = makePhone('Mike Q', [car()], counting);
    await mike.engine.create();
    const before = server.log.length;
    const first = mike.engine.sync();
    const second = mike.engine.sync();
    const third = mike.engine.sync();
    expect(second).toBe(first);
    await Promise.all([first, second, third]);
    expect(most).toBe(1);
    // Two rounds, each one fetch (there was nothing to send): the second and third calls share one.
    expect(server.log.slice(before).map((r) => r.method)).toEqual(['GET', 'GET']);
    expect(mike.engine.status().syncing).toBe(false);
  });

  it('settles when the app reports every save, the engine’s own included', async () => {
    const { mike, debbie } = await family();
    debbie.afterMerge = () => debbie.engine.localChanged();
    const before = server.log.length;
    ride(mike);
    await settle(mike, debbie);
    expect(left(debbie)).toBe(19);
    const hers = server.log.slice(before).filter((r) => r.authorization === `Bearer ${stored(debbie).token}`);
    expect(hers.map((r) => r.method)).toEqual(['GET', 'GET']); // one for each time she was asked to sync
    expect(debbie.engine.status()).toMatchObject({ syncing: false, pending: 0 });
  });

  it('tells the app when something changed', async () => {
    const { mike, debbie } = await family();
    const [changes, merges] = [debbie.changes, debbie.merges];
    ride(mike);
    await settle(mike, debbie);
    expect(debbie.merges).toBe(merges + 1);
    expect(debbie.changes).toBeGreaterThan(changes);
    // A sync that brings nothing leaves the passes alone.
    await settle(mike, debbie);
    expect(debbie.merges).toBe(merges + 1);
  });
});

describe('unreliable networks', () => {
  it('keeps changes made offline through a restart of the app', async () => {
    const { mike, debbie } = await family();
    mike.client.offline = true;
    ride(mike, CAR, 5);
    await mike.engine.sync();
    expect(mike.engine.status()).toMatchObject({ pending: 1, error: 'Couldn’t reach the server' });

    mike.restart();
    expect(mike.engine.status()).toMatchObject({ state: 'active', pending: 1, syncing: false });
    mike.client.offline = false;
    await settle(mike, debbie);
    expect(left(debbie)).toBe(15);
    expect(mike.engine.status()).toMatchObject({ pending: 0, error: null });
  });

  it('never throws from localChanged, and saves the change before sending it', async () => {
    const { mike } = await family();
    mike.client.offline = true;
    expect(() => ride(mike)).not.toThrow();
    await mike.engine.sync();
    expect(stored(mike).outbox).toHaveLength(1);
    expect(stored(mike).outbox[0]).toEqual({ id: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/), data: expect.stringMatching(/^[A-Za-z0-9_-]+$/) });
  });

  it('doesn’t store an upload twice when the answer to it was lost', async () => {
    const { mike, debbie } = await family();
    const before = await eventCount(mike);
    ride(mike);
    mike.client.loseResponses = 1; // the upload arrives; its answer doesn't
    await mike.engine.sync();
    expect(await eventCount(mike)).toBe(before + 1);
    expect(mike.engine.status()).toMatchObject({ pending: 1, error: 'Couldn’t reach the server' });

    await settle(mike, debbie);
    expect(await eventCount(mike)).toBe(before + 1);
    expect(mike.engine.status()).toMatchObject({ pending: 0, error: null });
    expect([left(mike), left(debbie)]).toEqual([19, 19]);
  });

  it('still fetches when the server refuses what this phone has to send', async () => {
    const refusal = '{"error":{"code":"channel_full","message":"full"}}';
    const full = (inner: typeof fetch): typeof fetch => async (input, init) =>
      init?.method === 'POST' && String(input).endsWith('/events') ? new Response(refusal, { status: 409 }) : inner(input, init);
    const mike = makePhone('Mike Q', [car()]);
    const debbie = makePhone('Deb B', [], full);
    await mike.engine.create();
    await debbie.engine.join((await mike.engine.invite()).payload);
    expect(content(debbie)).toEqual(content(mike));
    ride(mike);
    ride(debbie);
    await settle(mike, debbie);
    expect(left(debbie)).toBe(18); // Mike's ride arrived
    expect(left(mike)).toBe(19); // hers couldn't be sent
    expect(debbie.engine.status()).toMatchObject({ state: 'active', error: 'The family’s history is full' });
    expect(debbie.engine.status().pending).toBeGreaterThan(0);
  });

  it('doesn’t take a pass the app couldn’t save for one deleted here', async () => {
    const { mike, debbie } = await family();
    const { cursor } = stored(debbie);
    debbie.full = true;
    add(mike, walkOn());
    await settle(mike, debbie);
    expect(debbie.engine.status()).toMatchObject({ state: 'active', error: 'Couldn’t save the family’s changes on this phone' });
    expect(stored(debbie).cursor).toBe(cursor);
    ride(debbie); // a change of her own, later: the walk-on pass must not go out as deleted
    await settle(mike, debbie);
    expect(mike.passes.map((p) => p.number).sort()).toEqual([CAR, WALK].sort());

    debbie.full = false;
    await settle(mike, debbie);
    expect(debbie.engine.status().error).toBeNull();
    expect(content(debbie)).toEqual(content(mike));
    expect(left(mike)).toBe(19);
  });

  it('skips events it can’t read, and carries on', async () => {
    const { mike, debbie } = await family();
    const api = familyApi(server.fetch, '');
    const keys = await deriveKeys(stored(mike).key);
    const strangers = await deriveKeys(newFamilyKey());
    const eve = { v: 1, t: 'device', at: clock, by: 'Eve', dev: 'eeeeeeeeeeee' };
    const valid = await encryptOp(keys, eve);
    const junk = [
      await encryptOp({ ...strangers, channel: keys.channel }, eve), // another family's key
      valid.slice(0, 30), // truncated
      'AAAA',
      'not base64url at all!',
      await encryptOp(keys, { ...eve, t: 'pass', pass: { number: CAR, total: -3 } }), // a pass that isn't one
      await encryptOp(keys, { ...eve, v: 2 }), // a later version
      await encryptOp(keys, { ...eve, t: 'party' }), // a type this version doesn't know
      await encryptOp(keys, 'hello'),
    ];
    await api.postEvents(sessionOf(mike), junk.map((data) => ({ id: newEventId(), data })));
    await settle(mike, debbie);
    // Skipped for good: the cursor is past them, and they aren't asked for again.
    for (const p of [mike, debbie]) expect(stored(p).cursor).toBe(await eventCount(mike));
    ride(mike);
    await settle(mike, debbie);

    expect(left(debbie)).toBe(19);
    expect(content(debbie)).toEqual(content(mike));
    for (const p of [mike, debbie]) {
      expect(p.engine.status()).toMatchObject({ state: 'active', pending: 0, error: null });
      expect(stored(p).cursor).toBe(await eventCount(mike));
    }
    expect((await mike.engine.devices()).map((d) => d.name)).toEqual(['Mike Q', 'Deb B']); // no Eve
  });

  it('starts as in no family when its stored state is damaged', () => {
    const mike = makePhone('Mike Q', [car()]);
    for (const bad of ['{not json', '[]', '{"removed":false}', JSON.stringify({ removed: false, key: 'short', channel: 'x' })]) {
      mike.storage.setItem(FAMILY_STORAGE_KEY, bad);
      mike.restart();
      expect(mike.engine.status().state, bad).toBe('none');
    }
  });

  it('picks up where it left off after a restart', async () => {
    const { mike, debbie } = await family();
    const before = stored(debbie);
    debbie.restart();
    expect(debbie.engine.status()).toMatchObject({ state: 'active', lastSyncAt: before.lastSyncAt, pending: 0 });
    const requests = server.log.length;
    ride(mike);
    await settle(mike, debbie);
    expect(left(debbie)).toBe(19);
    // She asked only for what came after her cursor, and sent nothing she had sent before.
    const hers = server.log.slice(requests).filter((r) => r.authorization === `Bearer ${before.token}`);
    const asked = hers.map((r) => `${r.method} ${r.url.split('/').pop()}`);
    expect(asked).toEqual([`GET events?after=${before.cursor}`, `GET events?after=${before.cursor + 1}`]);
  });
});

describe('leaving and being removed', () => {
  it('tells a removed phone, which keeps its passes and gets nothing more', async () => {
    const { mike, debbie } = await family();
    const invite = await mike.engine.invite();
    const hers = (await mike.engine.devices()).find((d) => !d.current)!;
    const oldSession = sessionOf(debbie);
    await mike.engine.removeDevice(hers.id);
    expect((await mike.engine.devices()).map((d) => d.name)).toEqual(['Mike Q']);

    ride(mike);
    ride(debbie); // she doesn't know yet
    await settle(mike, debbie);
    expect(debbie.engine.status()).toEqual({ state: 'removed', syncing: false, lastSyncAt: null, pending: 0, error: null });
    expect(left(debbie)).toBe(19); // her passes, with her own ride, are still there
    expect(left(mike)).toBe(19); // and her ride didn't reach the family
    expect(stored(debbie)).toEqual({ removed: true }); // key, token and outbox forgotten
    await expect(familyApi(server.fetch, '').events(oldSession, 0)).rejects.toMatchObject({ status: 401 });

    // Still removed after the app restarts, until she has seen it.
    debbie.restart();
    expect(debbie.engine.status().state).toBe('removed');
    const requests = server.log.length;
    ride(debbie);
    await debbie.engine.sync();
    expect(server.log.length).toBe(requests);
    debbie.engine.dismissRemoved();
    expect(debbie.engine.status().state).toBe('none');
    expect(debbie.storage.data.size).toBe(0);

    // The invitation she joined with can't be used again; a new one can.
    expect((await failure(debbie.engine.join(stored(mike).key + '.' + 'A'.repeat(22)))).code).toBe('invalid_invite');
    await debbie.engine.join(invite.payload);
    await settle(debbie, mike);
    expect([left(mike), left(debbie)]).toEqual([17, 17]); // his ride and both of hers, now shared
    expect((await failure(makePhone('Sam').engine.join(invite.payload))).code).toBe('invalid_invite');
  });

  it('can’t rejoin with the invitation it used before', async () => {
    const mike = makePhone('Mike Q', [car()]);
    const debbie = makePhone('Deb B');
    await mike.engine.create();
    const { payload } = await mike.engine.invite();
    await debbie.engine.join(payload);
    await mike.engine.removeDevice((await mike.engine.devices())[1].id);
    await debbie.engine.sync();
    expect(debbie.engine.status().state).toBe('removed');
    expect(await failure(debbie.engine.join(payload))).toMatchObject({ code: 'invalid_invite' });
    expect(debbie.engine.status().state).toBe('removed');
    expect(content(debbie)).toEqual(content(mike));
  });

  it('notices the removal on any request, not only a sync', async () => {
    const { mike, debbie } = await family();
    await mike.engine.removeDevice((await mike.engine.devices())[1].id);
    expect(await failure(debbie.engine.invite())).toMatchObject({ code: 'removed', message: 'This phone was removed from the family' });
    expect(debbie.engine.status().state).toBe('removed');
  });

  it('leaves: the passes stay, the family goes on without the phone', async () => {
    const { mike, debbie } = await family();
    await debbie.engine.leave();
    expect(debbie.engine.status()).toEqual({ state: 'none', syncing: false, lastSyncAt: null, pending: 0, error: null });
    expect(debbie.storage.data.size).toBe(0);
    expect(debbie.passes).toHaveLength(1);
    expect((await mike.engine.devices()).map((d) => d.name)).toEqual(['Mike Q']);
    ride(mike);
    ride(debbie);
    await settle(mike, debbie);
    expect([left(mike), left(debbie)]).toEqual([19, 19]); // each its own ride only

    // Removing yourself in the list of phones is leaving, and leaving works without a connection.
    const own: string = stored(mike).deviceId;
    mike.client.offline = true;
    await mike.engine.removeDevice(own);
    expect(mike.engine.status().state).toBe('none');
    expect(mike.passes).toHaveLength(1);
  });
});

describe('recovery code', () => {
  it('lets phones in again and again, until it is cancelled or replaced', async () => {
    const mike = makePhone('Mike Q', [car(), walkOn()]);
    await mike.engine.create();
    expect(await mike.engine.recoveryStatus()).toEqual({ exists: false, createdAt: null });
    const recovery = await mike.engine.createRecovery();
    expect(recovery.code).toMatch(/^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{22}$/);
    expect(recovery.link).toBe(`${APP}#recover=${recovery.code}`);
    expect(parseFamilyLink(recovery.link)).toEqual({ kind: 'recover', payload: recovery.code });
    expect(await mike.engine.recoveryStatus()).toEqual({ exists: true, createdAt: clock });

    // Mike's phone is lost. Months later, a new one gets everything back, twice over.
    tick(200 * 24 * 60);
    const replacement = makePhone('Mike Q');
    expect(await replacement.engine.join(recovery.code)).toBe('recovery');
    expect(content(replacement)).toEqual(content(mike));
    const tablet = makePhone('Mike Q');
    expect(await tablet.engine.join(recovery.link)).toBe('recovery');
    expect(content(tablet)).toEqual(content(mike));
    expect((await replacement.engine.devices()).map((d) => d.via)).toEqual(['create', 'recovery', 'recovery']);

    // A new code replaces the old one.
    const second = await replacement.engine.createRecovery();
    expect((await failure(makePhone('Eve').engine.join(recovery.code))).code).toBe('invalid_invite');
    const sam = makePhone('Sam');
    await sam.engine.join(second.code);
    expect(content(sam)).toEqual(content(mike));

    await replacement.engine.cancelRecovery();
    expect(await mike.engine.recoveryStatus()).toEqual({ exists: false, createdAt: null });
    expect((await failure(makePhone('Eve').engine.join(second.code))).code).toBe('invalid_invite');
  });
});

describe('what the server gets to see', () => {
  it('is never the family key, a pass number or a name', async () => {
    const { mike, debbie } = await family([useRides(car(), 1, tick(), 'Mike Q'), walkOn()], [truck()]);
    ride(debbie, TRUCK);
    act(mike, onPass(CAR, (p) => editPass(p, fields({ name: 'Blue car' }), tick(), 'Mike Q')));
    drop(mike, WALK);
    await settle(mike, debbie);
    const recovery = await mike.engine.createRecovery();
    const sam = makePhone('Sam Example');
    await sam.engine.join(recovery.code);
    await mike.engine.devices();
    await settle(mike, debbie, sam);
    expect(content(sam)).toEqual(content(mike));

    const key: string = stored(mike).key;
    const names = ['Mike Q', 'Deb B', 'Sam Example', 'Red car', 'Blue car', 'Old truck', 'Walk-on'];
    const secrets = [key, recovery.code, CAR, WALK, TRUCK, ...names, '20261023-12345678', '2027-02-20'];
    expect(server.log.length).toBeGreaterThan(20);
    for (const request of server.log) {
      const sent = `${request.method} ${request.url} ${request.authorization} ${request.body}`;
      for (const secret of secrets) {
        expect(sent.includes(secret), `${secret} in ${sent.slice(0, 80)}`).toBe(false);
        expect(sent.includes(encodeURIComponent(secret)), secret).toBe(false);
      }
    }
    // What it does get: the channel ID, hashes and codes, and events it can't read.
    const paths = new Set(server.log.map((r) => `${r.method} ${r.url.replace(stored(mike).channel, ':channel').replace(/\?.*$/, '')}`));
    expect([...paths].sort()).toEqual([
      'GET /api/families/:channel/devices',
      'GET /api/families/:channel/events',
      'POST /api/families',
      'POST /api/families/:channel/events',
      'POST /api/families/:channel/invites',
      'POST /api/families/:channel/join',
    ]);
    for (const request of server.log.filter((r) => r.method === 'POST' && r.url.endsWith('/events'))) {
      for (const event of JSON.parse(request.body!).events) {
        expect(Object.keys(event).sort()).toEqual(['data', 'id']);
        expect(event.data).toMatch(/^[A-Za-z0-9_-]+$/);
      }
    }
  });
});

describe('photos', () => {
  const PHOTO = 'AAAAAAAAAAAAAAAAAAAAAA';
  const OTHER = 'BBBBBBBBBBBBBBBBBBBBBB';
  const picture = (seed: number) => Uint8Array.from({ length: 4000 }, (_, i) => (i * 31 + seed) % 256);
  const zoo = (photo: string | null = PHOTO) =>
    createPass(fields({ kind: 'other', name: 'Zoo', number: '', total: 0, remaining: 0, order: '', notes: 'Family level', photo }), tick(), 'zoo', 'Mike Q');
  const blobs = (p: Phone) => server.blobsOf(stored(p).channel);
  const zooOf = (p: Phone) => p.passes.find((x) => x.name === 'Zoo')!;

  /** Mike and Debbie in a family, Mike with a pass that has a photo. */
  async function family(): Promise<{ mike: Phone; debbie: Phone }> {
    const mike = makePhone('Mike Q', [zoo()]);
    mike.photos.set(PHOTO, picture(1));
    await mike.engine.create();
    const debbie = makePhone('Deb B');
    await debbie.engine.join((await mike.engine.invite()).link);
    return { mike, debbie };
  }

  it('a pass’s photo reaches the other phones, and the server holds it only encrypted', async () => {
    const { mike, debbie } = await family();
    expect(zooOf(debbie)).toMatchObject({ kind: 'other', total: 0, notes: 'Family level', photo: PHOTO });
    expect(debbie.photos.get(PHOTO)).toEqual(picture(1));
    expect(mike.engine.status().error).toBeNull();

    const held = blobs(mike).get(PHOTO)!;
    expect(held.length).toBe(4000 + 1 + 12 + 16); // version, IV and tag around bytes of the same length
    // No run of the picture's bytes is in what the server holds.
    const text = Buffer.from(held).toString('latin1');
    expect(text.includes(Buffer.from(picture(1).slice(0, 16)).toString('latin1'))).toBe(false);
    // The upload was the only request that carried the photo, and it was those same bytes.
    const uploads = server.log.filter((r) => r.bytes);
    expect(uploads).toHaveLength(1);
    expect(uploads[0].bytes).toEqual(held);
  });

  it('a photo is sent once, not with every sync', async () => {
    const { mike, debbie } = await family();
    const before = server.log.length;
    act(mike, onPass(zooOf(mike).number, (x) => ({ ...x, notes: 'Renewed', editedAt: tick().getTime() })));
    await settle(mike, debbie);
    expect(zooOf(debbie).notes).toBe('Renewed');
    const since = server.log.slice(before);
    expect(since.some((r) => r.url.includes('/blobs'))).toBe(false);
  });

  it('a photo added to a pass later, on another phone, is shared too', async () => {
    const { mike, debbie } = await family();
    debbie.photos.set(OTHER, picture(2));
    act(debbie, onPass(zooOf(debbie).number, (x) => editPass(x, { ...fields(), kind: 'other', name: 'Zoo', number: '', total: 0, order: '', photo: OTHER }, tick(), 'Deb B')));
    await settle(debbie, mike);
    expect(zooOf(mike).photo).toBe(OTHER);
    expect(mike.photos.get(OTHER)).toEqual(picture(2));
    // The photo it replaced is gone from the server: no pass uses it.
    expect([...blobs(mike).keys()]).toEqual([OTHER]);
  });

  it('deleting the pass deletes its photo from the server', async () => {
    const { mike, debbie } = await family();
    drop(debbie, zooOf(debbie).number);
    await settle(debbie, mike);
    expect(mike.passes).toEqual([]);
    expect(blobs(mike).size).toBe(0);
  });

  it('a photo that isn’t on the server yet is fetched by a later sync', async () => {
    const mike = makePhone('Mike Q', [zoo()]);
    await mike.engine.create(); // the picture itself isn't on Mike's phone yet either
    const debbie = makePhone('Deb B');
    await debbie.engine.join((await mike.engine.invite()).link);
    expect(zooOf(debbie).photo).toBe(PHOTO);
    expect(debbie.photos.size).toBe(0);
    expect(debbie.engine.status().error).toBeNull();

    mike.photos.set(PHOTO, picture(1));
    await mike.engine.sync();
    const changes = debbie.changes;
    await debbie.engine.sync();
    expect(debbie.photos.get(PHOTO)).toEqual(picture(1));
    expect(debbie.changes).toBeGreaterThan(changes); // the app is told, so it can show the picture
  });

  it('a photo lost from the server is sent again by a phone that still has it', async () => {
    const { mike, debbie } = await family();
    blobs(mike).clear();
    // Nothing notices during ordinary syncs: the phones believe it is there.
    await settle(mike, debbie);
    expect(blobs(mike).size).toBe(0);
    // The next time the app starts it looks at what the server really holds.
    debbie.restart();
    await debbie.engine.sync();
    expect([...blobs(mike).keys()]).toEqual([PHOTO]);
    const carol = makePhone('Carol');
    await carol.engine.join((await mike.engine.invite()).link);
    expect(carol.photos.get(PHOTO)).toEqual(picture(1));
  });

  it('a photo no pass uses is left alone for a day, then deleted', async () => {
    const { mike, debbie } = await family();
    // Left behind by a phone that never got to say which pass it was for.
    const api = familyApi(server.fetch, '');
    await api.putBlob(sessionOf(mike), OTHER, picture(9));
    debbie.restart();
    await debbie.engine.sync();
    expect([...blobs(mike).keys()].sort()).toEqual([PHOTO, OTHER].sort());
    tick(23 * 60);
    await debbie.engine.sync();
    expect(blobs(mike).has(OTHER)).toBe(true);
    tick(2 * 60);
    await debbie.engine.sync();
    expect([...blobs(mike).keys()]).toEqual([PHOTO]);
  });

  it('a full family says so, keeps the photo on the phone, and still syncs the pass', async () => {
    const mike = makePhone('Mike Q', [zoo()]);
    mike.photos.set(PHOTO, picture(1));
    server.storageLimit = 3000;
    await mike.engine.create();
    expect(mike.engine.status().error).toMatch(/storage is full/);
    expect(mike.engine.status().pending).toBe(0);
    expect(mike.photos.has(PHOTO)).toBe(true);
    expect(await mike.engine.storage()).toMatchObject({ limit: 3000 });
    // Room is made: the next sync sends it.
    server.storageLimit = 25 * 1024 * 1024;
    await mike.engine.sync();
    expect(mike.engine.status().error).toBeNull();
    expect(blobs(mike).has(PHOTO)).toBe(true);
  });

  it('a photo the server swapped for another one is not accepted', async () => {
    const { mike } = await family();
    mike.photos.set(OTHER, picture(2));
    add(mike, createPass(fields({ kind: 'other', name: 'Pool', number: '', total: 0, order: '', photo: OTHER }), tick(), 'pool', 'Mike Q'));
    await mike.engine.sync();
    // The server hands out the zoo's photo under the pool's ID.
    blobs(mike).set(OTHER, blobs(mike).get(PHOTO)!);
    const carol = makePhone('Carol');
    await carol.engine.join((await mike.engine.invite()).link);
    expect(carol.photos.get(PHOTO)).toEqual(picture(1));
    expect(carol.photos.has(OTHER)).toBe(false);
  });

  it('state stored before photos existed is still read', async () => {
    const mike = makePhone('Mike Q', [car()]);
    await mike.engine.create();
    const { photosUp: _up, strays: _strays, ...old } = stored(mike);
    mike.storage.setItem(FAMILY_STORAGE_KEY, JSON.stringify(old));
    mike.restart();
    expect(mike.engine.status().state).toBe('active');
    await mike.engine.sync();
    expect(mike.engine.status().error).toBeNull();
  });
});
