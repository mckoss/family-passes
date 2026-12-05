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
}

let ids = 0;
function phone(name: string, passes: Pass[] = []): Phone {
  const p: Phone = { name, passes, engine: undefined as unknown as FamilyEngine };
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
});
