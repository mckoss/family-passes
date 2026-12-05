// The app's family engine against the real server, over HTTP: what the unit tests on each side
// can't show, which is that the two agree on the protocol in docs/family-protocol.md.

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.ts';
import { openStore, type Store } from '../server/db.ts';
import { deriveKeys } from '../src/family/crypto';
import { FamilyEngine, FamilyError, parseFamilyLink } from '../src/family/engine';
import { createPass, remainingOf, useRides, type Pass, type PassFields } from '../src/passes';

const CAR = '1234567890123456789012';
const WALK = '9876543210987654321098';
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
let store: Store;
let server: Server;
let base: string;
const tick = (minutes = 1): Date => new Date((clock += minutes * 60_000));

beforeEach(async () => {
  clock = Date.parse('2026-12-03T18:00:00Z');
  store = openStore(':memory:');
  const app = createApp({ store, staticDir: '/nonexistent', version: 'test', now: () => clock });
  server = createServer(app.handler);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  store.close();
});

interface Phone {
  name: string;
  passes: Pass[];
  engine: FamilyEngine;
  /** The photos kept on the phone, by ID. */
  photos: Map<string, Uint8Array>;
}

let ids = 0;
function phone(name: string, passes: Pass[] = []): Phone {
  const p: Phone = { name, passes, engine: undefined as unknown as FamilyEngine, photos: new Map() };
  p.engine = new FamilyEngine({
    fetch,
    storage: new MemoryStorage(),
    now: () => clock,
    apiBase: base,
    appUrl: () => APP,
    getPasses: () => p.passes,
    setPasses: (next) => (p.passes = next),
    getUser: () => p.name,
    newId: () => `id${++ids}`,
    onChange: () => {},
    photos: {
      list: async () => [...p.photos.keys()],
      get: async (id) => p.photos.get(id) ?? null,
      put: async (id, bytes) => void p.photos.set(id, bytes),
    },
  });
  return p;
}

const fields = (over: Partial<PassFields>): PassFields => ({
  kind: 'vehicle',
  name: 'Car',
  number: CAR,
  total: 20,
  remaining: 20,
  expires: '2027-04-03',
  order: '20261204-00000001',
  notes: '',
  photo: null,
  ...over,
});

/** A change made on a phone, the way the app makes one. */
async function change(p: Phone, next: Pass[]): Promise<void> {
  p.passes = next;
  p.engine.localChanged();
  await p.engine.sync();
}

const numbers = (p: Phone) => p.passes.map((x) => x.number).sort();
const pass = (p: Phone, number: string) => p.passes.find((x) => x.number === number)!;

describe('the family engine against the real server', () => {
  it('shares passes, rides, removals and names between phones, and nothing readable with the server', async () => {
    const mike = phone('Mike', [createPass(fields({}), tick(), 'm1', 'Mike')]);
    await mike.engine.create();
    expect(mike.engine.status()).toMatchObject({ state: 'active', pending: 0, error: null });

    // Debbie joins with a pass of her own: each phone ends up with both.
    const invite = await mike.engine.invite();
    expect(invite.link.startsWith(`${APP}#join=`)).toBe(true);
    expect(invite.expiresAt).toBe(clock + 24 * 60 * 60_000);
    const debbie = phone('Debbie', [createPass(fields({ kind: 'passenger', name: 'Walk-on', number: WALK, total: 10, remaining: 10 }), tick(), 'd1', 'Debbie')]);
    expect(await debbie.engine.join(invite.link)).toBe('invite');
    await mike.engine.sync();
    expect(numbers(mike)).toEqual([CAR, WALK].sort());
    expect(numbers(debbie)).toEqual([CAR, WALK].sort());
    expect(pass(debbie, CAR).addedBy).toBe('Mike');
    expect(pass(mike, WALK).addedBy).toBe('Debbie');

    // An invitation works once.
    const late = phone('Sam');
    await expect(late.engine.join(invite.link)).rejects.toMatchObject({ code: 'invalid_invite' });
    expect(late.engine.status().state).toBe('none');

    // A ride used on one phone shows on the other, with who used it.
    await change(debbie, debbie.passes.map((p) => (p.number === CAR ? useRides(p, 1, tick(), 'Debbie') : p)));
    await mike.engine.sync();
    expect(remainingOf(pass(mike, CAR))).toBe(19);
    expect(pass(mike, CAR).events.at(-1)).toMatchObject({ by: 'Debbie', type: 'use', n: 1 });

    // Both use a ride before either syncs: both count.
    mike.passes = mike.passes.map((p) => (p.number === CAR ? useRides(p, 1, tick(), 'Mike') : p));
    debbie.passes = debbie.passes.map((p) => (p.number === CAR ? useRides(p, 2, tick(), 'Debbie') : p));
    mike.engine.localChanged();
    debbie.engine.localChanged();
    await mike.engine.sync();
    await debbie.engine.sync();
    await mike.engine.sync();
    expect(remainingOf(pass(mike, CAR))).toBe(16);
    expect(remainingOf(pass(debbie, CAR))).toBe(16);

    // A pass deleted on one phone goes from the other.
    tick();
    await change(mike, mike.passes.filter((p) => p.number !== WALK));
    await debbie.engine.sync();
    expect(numbers(debbie)).toEqual([CAR]);

    // The phones know each other's names.
    const devices = await mike.engine.devices();
    expect(devices.map((d) => [d.name, d.via, d.current])).toEqual([
      ['Mike', 'create', true],
      ['Debbie', 'invite', false],
    ]);

    // The server holds the events, and none of it is readable: no pass number, name or person.
    const { channel } = await deriveKeys(parseFamilyLink(invite.link)!.payload.split('.')[0]);
    const stored = store.eventsAfter(channel, 0, 1000);
    expect(stored.length).toBeGreaterThan(4);
    const everything = JSON.stringify(stored);
    for (const secret of [CAR, WALK, 'Mike', 'Debbie', 'Walk-on', '20261204', parseFamilyLink(invite.link)!.payload.split('.')[0]]) {
      expect(everything).not.toContain(secret);
    }
  });

  it('lets a new phone in with the recovery code, any number of times, until it is cancelled', async () => {
    const mike = phone('Mike', [createPass(fields({}), tick(), 'm1', 'Mike')]);
    await mike.engine.create();
    expect(await mike.engine.recoveryStatus()).toEqual({ exists: false, createdAt: null });
    const recovery = await mike.engine.createRecovery();
    expect(recovery.link).toBe(`${APP}#recover=${recovery.code}`);
    expect(await mike.engine.recoveryStatus()).toEqual({ exists: true, createdAt: clock });

    // Long after an invitation would have expired, and twice.
    tick(60 * 24 * 30);
    for (const name of ['New phone', 'Another']) {
      const p = phone(name);
      expect(await p.engine.join(recovery.link)).toBe('recovery');
      expect(numbers(p)).toEqual([CAR]);
    }

    await mike.engine.cancelRecovery();
    const late = phone('Late');
    await expect(late.engine.join(recovery.code)).rejects.toBeInstanceOf(FamilyError);
    expect(late.engine.status().state).toBe('none');
  });

  it('stops a removed phone getting anything new, and leaves its passes on it', async () => {
    const mike = phone('Mike', [createPass(fields({}), tick(), 'm1', 'Mike')]);
    await mike.engine.create();
    const debbie = phone('Debbie');
    await debbie.engine.join((await mike.engine.invite()).link);
    expect(numbers(debbie)).toEqual([CAR]);

    const theirs = (await mike.engine.devices()).find((d) => !d.current)!;
    await mike.engine.removeDevice(theirs.id);
    await change(mike, mike.passes.map((p) => useRides(p, 1, tick(), 'Mike')));

    await debbie.engine.sync();
    expect(debbie.engine.status().state).toBe('removed');
    expect(numbers(debbie)).toEqual([CAR]);
    expect(remainingOf(pass(debbie, CAR))).toBe(20);
    expect((await mike.engine.devices()).length).toBe(1);
  });

  it('shares a pass’s photo, which the server holds only encrypted and counts against the family’s 25 MB', async () => {
    const PHOTO = 'AAAAAAAAAAAAAAAAAAAAAA';
    // Bytes that would be easy to spot if they were stored as they are.
    const picture = Uint8Array.from({ length: 200_000 }, (_, i) => (i % 251) ^ 0x5a);
    const zoo = createPass(fields({ kind: 'other', name: 'Zoo', number: '', total: 0, remaining: 0, order: '', notes: 'Family level', photo: PHOTO }), tick(), 'z1', 'Mike');
    const mike = phone('Mike', [zoo]);
    mike.photos.set(PHOTO, picture);
    await mike.engine.create();
    expect(mike.engine.status()).toMatchObject({ state: 'active', pending: 0, error: null });

    const invite = await mike.engine.invite();
    const debbie = phone('Debbie');
    await debbie.engine.join(invite.link);
    expect(debbie.passes[0]).toMatchObject({ kind: 'other', name: 'Zoo', total: 0, notes: 'Family level', photo: PHOTO });
    expect(debbie.photos.get(PHOTO)).toEqual(picture);

    const { channel } = await deriveKeys(parseFamilyLink(invite.link)!.payload.split('.')[0]);
    const held = store.blob(channel, PHOTO)!;
    expect(held.length).toBe(picture.length + 29);
    expect(Buffer.from(held).includes(Buffer.from(picture.slice(0, 32)))).toBe(false);
    expect(JSON.stringify(store.eventsAfter(channel, 0, 1000))).not.toContain('Zoo');
    const usage = await debbie.engine.storage();
    expect(usage.limit).toBe(25 * 1024 * 1024);
    expect(usage.used).toBeGreaterThan(held.length);
    expect(usage.used).toBeLessThan(held.length + 20_000);

    // The pass deleted on one phone: the photo goes from the server once the other has heard.
    tick();
    await change(debbie, []);
    expect(store.blobs(channel)).toEqual([]);
    await mike.engine.sync();
    expect(mike.passes).toEqual([]);
    expect((await mike.engine.storage()).used).toBeLessThan(20_000);
  });

  it('refuses a photo when the family is full, and takes it once there is room', async () => {
    // A server with room for very little, to reach the limit without megabytes of test data.
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    const app = createApp({ store, staticDir: '/nonexistent', version: 'test', now: () => clock, limits: { channelBytes: 50_000 } });
    server = createServer(app.handler);
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const A = 'AAAAAAAAAAAAAAAAAAAAAA';
    const B = 'BBBBBBBBBBBBBBBBBBBBBB';
    const other = (name: string, photo: string) => createPass(fields({ kind: 'other', name, number: '', total: 0, remaining: 0, order: '', photo }), tick(), name, 'Mike');
    const mike = phone('Mike', [other('Zoo', A), other('Pool', B)]);
    mike.photos.set(A, new Uint8Array(30_000).fill(7));
    mike.photos.set(B, new Uint8Array(30_000).fill(9));
    await mike.engine.create();
    // Both passes are shared; only one photo fitted.
    expect(mike.engine.status()).toMatchObject({ state: 'active', pending: 0 });
    expect(mike.engine.status().error).toMatch(/storage is full/);
    const debbie = phone('Debbie');
    await debbie.engine.join((await mike.engine.invite()).link);
    expect(debbie.passes.map((p) => p.name).sort()).toEqual(['Pool', 'Zoo']);
    expect(debbie.photos.size).toBe(1);

    // The pass whose photo fitted is deleted: now the other photo goes up.
    const fitted = [...debbie.photos.keys()][0];
    tick();
    await change(mike, mike.passes.filter((p) => p.photo !== fitted));
    expect(mike.engine.status().error).toBeNull();
    await debbie.engine.sync();
    expect([...debbie.photos.keys()].sort()).toEqual([A, B]);
    expect(debbie.passes).toHaveLength(1);
  });
});