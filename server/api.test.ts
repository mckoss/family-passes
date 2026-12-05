import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp, type AppOptions, type Limits } from './app.ts';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from './db.ts';

const T0 = Date.UTC(2026, 11, 5, 12);
const MINUTE = 60_000;
const CHANNEL = 'c0ffee'.padEnd(32, '0');
const OTHER_CHANNEL = 'decade'.padEnd(32, '1');

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const newCode = (): string => randomBytes(16).toString('base64url');
/** A well-formed event; the server never looks inside `data`. */
function event(n: number, data = 'AQ' + 'x'.repeat(40)) {
  const id = Buffer.alloc(16);
  id.writeUInt32BE(n);
  return { id: id.toString('base64url'), data };
}
const events = (from: number, count: number) => Array.from({ length: count }, (_, i) => event(from + i));

interface Answer {
  status: number;
  headers: Headers;
  /** The parsed JSON body; undefined when there is none. */
  body: any;
}

interface CallOptions {
  token?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** The real handler on an ephemeral port, with an in-memory database and a clock the test moves. */
async function start(limits: Partial<Limits> = {}, options: Partial<AppOptions> = {}) {
  const store = options.store ?? openStore(':memory:');
  const clock = { now: T0 };
  const logs: string[] = [];
  const app = createApp({
    store,
    staticDir: '/nonexistent',
    version: '1.2.3',
    now: () => clock.now,
    log: (line) => logs.push(line),
    ...options,
    limits: { requestsPerMinute: 100_000, joinsPerMinute: 100_000, ...limits },
  });
  const server = createServer(app.handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  closers.push(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    if (!options.store) store.close();
  });

  async function call(method: string, path: string, { token, body, headers = {} }: CallOptions = {}): Promise<Answer> {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : undefined };
  }

  /** Creates a family and returns its first device. */
  async function family(channel = CHANNEL) {
    const res = await call('POST', '/api/families', { body: { channel } });
    expect(res.status).toBe(201);
    return { channel, deviceId: res.body.deviceId as string, token: res.body.token as string };
  }

  /** Registers a new invite or recovery code and returns it. */
  async function invite(token: string, kind: 'invite' | 'recovery' = 'invite', channel = CHANNEL) {
    const code = newCode();
    const res = await call('POST', `/api/families/${channel}/invites`, { token, body: { codeHash: sha256(code), kind } });
    expect(res.status).toBe(201);
    return code;
  }

  const join = (code: string, channel = CHANNEL) => call('POST', `/api/families/${channel}/join`, { body: { code } });

  return { app, store, clock, logs, port, call, family, invite, join };
}

const error = (code: string) => ({ error: { code, message: expect.any(String) } });

describe('health', () => {
  it('reports the version, uncached, with the security headers', async () => {
    const { call } = await start();
    const res = await call('GET', '/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, version: '1.2.3' });
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('answers unknown API routes and methods with a JSON 404', async () => {
    const { call } = await start();
    for (const [method, path] of [
      ['GET', '/api'],
      ['GET', '/api/nothing'],
      ['GET', '/api/families'],
      ['PUT', `/api/families/${CHANNEL}/events`],
      ['GET', `/api/families/${CHANNEL}/join`],
      ['DELETE', `/api/families/${CHANNEL}/devices`],
      ['GET', `/api/families/${CHANNEL}/events/extra`],
    ]) {
      const res = await call(method, path);
      expect([method, path, res.status]).toEqual([method, path, 404]);
      expect(res.body).toEqual(error('not_found'));
    }
  });
});

describe('creating a family', () => {
  it('makes the channel and its first device', async () => {
    const { call, family } = await start();
    const { deviceId, token } = await family();
    expect(deviceId).toMatch(/^[0-9a-f]{12}$/);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const res = await call('GET', `/api/families/${CHANNEL}/devices`, { token });
    expect(res.body.devices).toEqual([{ id: deviceId, createdAt: T0, lastSeenAt: T0, via: 'create', current: true }]);
  });

  it('refuses a channel that exists', async () => {
    const { call, family } = await start();
    await family();
    const res = await call('POST', '/api/families', { body: { channel: CHANNEL } });
    expect(res.status).toBe(409);
    expect(res.body).toEqual(error('exists'));
  });

  it('refuses malformed channel IDs and bodies', async () => {
    const { call } = await start();
    const bodies = [{ channel: 'abc' }, { channel: CHANNEL.toUpperCase() }, { channel: CHANNEL + '0' }, { channel: 5 }, {}, [], null, 'x', '{"channel":'];
    for (const body of bodies) {
      const res = await call('POST', '/api/families', { body: typeof body === 'string' ? body : JSON.stringify(body) });
      expect([body, res.status]).toEqual([body, 400]);
      expect(res.body).toEqual(error('bad_request'));
    }
  });

  it('answers 400 for a malformed channel ID in a path and 404 for an unknown channel', async () => {
    const { call, family } = await start();
    const { token } = await family();
    expect((await call('GET', '/api/families/XYZ/events', { token })).status).toBe(400);
    const unknown = await call('GET', `/api/families/${OTHER_CHANNEL}/events`, { token });
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual(error('not_found'));
  });
});

describe('device tokens', () => {
  it('are required, must be right, and work only on their own channel', async () => {
    const { call, family } = await start();
    const mine = await family();
    const theirs = await family(OTHER_CHANNEL);
    const path = `/api/families/${CHANNEL}/events`;
    const wrong = randomBytes(32).toString('base64url');

    for (const options of [{}, { token: wrong }, { token: theirs.token }, { token: 'short' }, { headers: { authorization: `Basic ${mine.token}` } }]) {
      const res = await call('GET', path, options);
      expect(res.status).toBe(401);
      expect(res.body).toEqual(error('unauthorized'));
    }
    expect((await call('POST', path, { token: theirs.token, body: { events: [event(1)] } })).status).toBe(401);
    expect((await call('GET', path, { token: mine.token })).status).toBe(200);
  });
});

describe('events', () => {
  it('are numbered from 1 and read back after a given seq', async () => {
    const { call, family } = await start();
    const { token } = await family();
    const path = `/api/families/${CHANNEL}/events`;
    expect((await call('GET', path, { token })).body).toEqual({ events: [], more: false });

    const first = await call('POST', path, { token, body: { events: events(1, 3) } });
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ seq: 3 });
    expect((await call('POST', path, { token, body: { events: events(4, 2) } })).body).toEqual({ seq: 5 });

    const all = await call('GET', path, { token });
    expect(all.body.more).toBe(false);
    expect(all.body.events).toEqual(events(1, 5).map((e, i) => ({ seq: i + 1, ...e })));
    expect((await call('GET', `${path}?after=0`, { token })).body).toEqual(all.body);
    expect((await call('GET', `${path}?after=3`, { token })).body.events.map((e: { seq: number }) => e.seq)).toEqual([4, 5]);
    expect((await call('GET', `${path}?after=5`, { token })).body).toEqual({ events: [], more: false });
    expect((await call('GET', `${path}?after=999`, { token })).body).toEqual({ events: [], more: false });
  });

  it('pages with `more`', async () => {
    const { call, family } = await start({ pageEvents: 2 });
    const { token } = await family();
    const path = `/api/families/${CHANNEL}/events`;
    await call('POST', path, { token, body: { events: events(1, 5) } });
    const seqs = async (after: number) => {
      const { body } = await call('GET', `${path}?after=${after}`, { token });
      return [body.events.map((e: { seq: number }) => e.seq), body.more];
    };
    expect(await seqs(0)).toEqual([[1, 2], true]);
    expect(await seqs(2)).toEqual([[3, 4], true]);
    expect(await seqs(4)).toEqual([[5], false]);
    expect(await seqs(3)).toEqual([[4, 5], false]);
  });

  it('returns at most 500 events by default', async () => {
    const { call, family } = await start();
    const { token } = await family();
    const path = `/api/families/${CHANNEL}/events`;
    for (const from of [0, 200, 400]) await call('POST', path, { token, body: { events: events(from, 200) } });
    const page = await call('GET', path, { token });
    expect(page.body.events).toHaveLength(500);
    expect(page.body.more).toBe(true);
    const rest = await call('GET', `${path}?after=500`, { token });
    expect(rest.body.events).toHaveLength(100);
    expect(rest.body.more).toBe(false);
  });

  it('ignores an event whose id the channel already has', async () => {
    const { call, family } = await start();
    const { token } = await family();
    const path = `/api/families/${CHANNEL}/events`;
    await call('POST', path, { token, body: { events: events(1, 2) } });
    // A retry of the same upload, then one that mixes old, new and a repeat within the request.
    expect((await call('POST', path, { token, body: { events: events(1, 2) } })).body).toEqual({ seq: 2 });
    const changed = { ...event(2), data: 'AQzzzz' };
    expect((await call('POST', path, { token, body: { events: [changed, event(3), event(3)] } })).body).toEqual({ seq: 3 });
    const { body } = await call('GET', path, { token });
    expect(body.events).toEqual(events(1, 3).map((e, i) => ({ seq: i + 1, ...e })));
  });

  it('refuses oversize data and too many events with 413', async () => {
    const { call, family } = await start();
    const { token } = await family();
    const path = `/api/families/${CHANNEL}/events`;
    const fits = await call('POST', path, { token, body: { events: [event(1, 'A'.repeat(16 * 1024))] } });
    expect(fits.status).toBe(200);
    const big = await call('POST', path, { token, body: { events: [event(2), event(3, 'A'.repeat(16 * 1024 + 1))] } });
    expect(big.status).toBe(413);
    expect(big.body).toEqual(error('too_large'));
    const many = await call('POST', path, { token, body: { events: events(10, 201) } });
    expect(many.status).toBe(413);
    expect(many.body).toEqual(error('too_large'));
    expect((await call('POST', path, { token, body: { events: events(10, 200) } })).body).toEqual({ seq: 201 });
    // Nothing from the refused uploads was stored.
    expect((await call('GET', `${path}?after=1`, { token })).body.events[0].id).toBe(event(10).id);
  });

  it('refuses, whole, an upload that would overfill the channel', async () => {
    const { call, family } = await start({ channelEvents: 5 });
    const { token } = await family();
    const path = `/api/families/${CHANNEL}/events`;
    await call('POST', path, { token, body: { events: events(1, 4) } });
    const full = await call('POST', path, { token, body: { events: events(5, 2) } });
    expect(full.status).toBe(409);
    expect(full.body).toEqual(error('channel_full'));
    expect((await call('GET', path, { token })).body.events).toHaveLength(4);
    expect((await call('POST', path, { token, body: { events: events(5, 1) } })).body).toEqual({ seq: 5 });
    // A retry of events already stored is still fine when full.
    expect((await call('POST', path, { token, body: { events: events(1, 5) } })).body).toEqual({ seq: 5 });
    expect((await call('POST', path, { token, body: { events: events(6, 1) } })).status).toBe(409);
  });

  it('refuses malformed uploads and reads', async () => {
    const { call, family } = await start();
    const { token } = await family();
    const path = `/api/families/${CHANNEL}/events`;
    const good = event(1);
    const bodies = [
      '{"events":',
      '',
      {},
      [],
      { events: {} },
      { events: [null] },
      { events: ['x'] },
      { events: [{ id: good.id }] },
      { events: [{ data: good.data }] },
      { events: [{ ...good, id: good.id.slice(1) }] },
      { events: [{ ...good, id: good.id + 'A' }] },
      { events: [{ ...good, id: good.id.slice(1) + '+' }] },
      { events: [{ ...good, data: '' }] },
      { events: [{ ...good, data: 'not base64url!' }] },
      { events: [{ ...good, data: 7 }] },
      { events: [event(2), { ...good, data: '=' }] },
    ];
    for (const body of bodies) {
      const res = await call('POST', path, { token, body: typeof body === 'string' ? body : JSON.stringify(body) });
      expect([body, res.status]).toEqual([body, 400]);
      expect(res.body).toEqual(error('bad_request'));
    }
    for (const after of ['-1', '1.5', 'x', '', '1e3', '99999999999999999999']) {
      const res = await call('GET', `${path}?after=${after}`, { token });
      expect([after, res.status]).toEqual([after, 400]);
    }
    expect((await call('GET', path, { token })).body).toEqual({ events: [], more: false });
  });

  it("update the device's lastSeenAt and nothing else does", async () => {
    const { call, family, clock } = await start();
    const { token } = await family();
    const lastSeenAt = async () => (await call('GET', `/api/families/${CHANNEL}/devices`, { token })).body.devices[0].lastSeenAt;
    clock.now += MINUTE;
    expect(await lastSeenAt()).toBe(T0);
    await call('GET', `/api/families/${CHANNEL}/events`, { token });
    expect(await lastSeenAt()).toBe(T0 + MINUTE);
    clock.now += MINUTE;
    await call('POST', `/api/families/${CHANNEL}/events`, { token, body: { events: [event(1)] } });
    expect(await lastSeenAt()).toBe(T0 + 2 * MINUTE);
  });
});

describe('invites', () => {
  it('let one more device join, once', async () => {
    const { call, family, invite, join, clock } = await start();
    const { token } = await family();
    const code = newCode();
    const made = await call('POST', `/api/families/${CHANNEL}/invites`, { token, body: { codeHash: sha256(code), kind: 'invite' } });
    expect(made.status).toBe(201);
    expect(made.body).toEqual({ expiresAt: T0 + 24 * 60 * MINUTE });

    clock.now += MINUTE;
    const joined = await join(code);
    expect(joined.status).toBe(201);
    expect(joined.body).toEqual({ deviceId: expect.stringMatching(/^[0-9a-f]{12}$/), token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), via: 'invite' });
    expect((await call('GET', `/api/families/${CHANNEL}/events`, { token: joined.body.token })).status).toBe(200);

    const again = await join(code);
    expect(again.status).toBe(403);
    expect(again.body).toEqual(error('invalid_invite'));
    // Several can be outstanding at once.
    const [a, b] = [await invite(token), await invite(token)];
    expect((await join(b)).status).toBe(201);
    expect((await join(a)).status).toBe(201);
  });

  it('expire after 24 hours', async () => {
    const { family, invite, join, clock } = await start();
    const { token } = await family();
    const [early, late] = [await invite(token), await invite(token)];
    clock.now += 24 * 60 * MINUTE - 1;
    expect((await join(early)).status).toBe(201);
    clock.now += 1;
    const res = await join(late);
    expect(res.status).toBe(403);
    expect(res.body).toEqual(error('invalid_invite'));
  });

  it('refuse unknown codes, other channels and malformed requests', async () => {
    const { call, family, invite, join } = await start();
    const { token } = await family();
    await family(OTHER_CHANNEL);
    const code = await invite(token);

    expect((await join(newCode())).status).toBe(403);
    const elsewhere = await join(code, OTHER_CHANNEL);
    expect(elsewhere.status).toBe(403);
    expect(elsewhere.body).toEqual(error('invalid_invite'));
    const nowhere = await join(code, 'ab'.repeat(16));
    expect(nowhere.status).toBe(404);
    expect(nowhere.body).toEqual(error('not_found'));
    for (const body of [{}, { code: 'short' }, { code: code + 'A' }, { code: 5 }, []]) {
      expect((await call('POST', `/api/families/${CHANNEL}/join`, { body })).status).toBe(400);
    }
    for (const body of [{}, { codeHash: sha256(code) }, { codeHash: 'abc', kind: 'invite' }, { codeHash: sha256(code).toUpperCase(), kind: 'invite' }, { codeHash: sha256(code), kind: 'other' }]) {
      expect((await call('POST', `/api/families/${CHANNEL}/invites`, { token, body })).status).toBe(400);
    }
    expect((await call('POST', `/api/families/${CHANNEL}/invites`, { body: { codeHash: sha256(code), kind: 'invite' } })).status).toBe(401);
    expect((await join(code)).status).toBe(201);
  });

  it('stop at the device cap without being used up', async () => {
    const { call, family, invite, join } = await start({ devices: 3 });
    const { token } = await family();
    const codes = [await invite(token), await invite(token), await invite(token)];
    const second = await join(codes[0]);
    expect((await join(codes[1])).status).toBe(201);
    const refused = await join(codes[2]);
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual(error('too_many_devices'));
    // Once a device leaves there is room, and the same invite still works.
    expect((await call('DELETE', `/api/families/${CHANNEL}/devices/${second.body.deviceId}`, { token })).status).toBe(204);
    expect((await join(codes[2])).status).toBe(201);
  });

  it('keep only the newest outstanding ones past the cap', async () => {
    const { family, invite, join, clock } = await start({ invites: 3 });
    const { token } = await family();
    const codes: string[] = [];
    for (let i = 0; i < 5; i++) {
      codes.push(await invite(token));
      clock.now += 1000;
    }
    expect((await join(codes[0])).status).toBe(403);
    expect((await join(codes[1])).status).toBe(403);
    for (const code of codes.slice(2)) expect((await join(code)).status).toBe(201);
  });
});

describe('the recovery code', () => {
  it('is reported, works any number of times and never expires', async () => {
    const { call, family, invite, join, clock } = await start();
    const { token } = await family();
    const path = `/api/families/${CHANNEL}/recovery`;
    expect((await call('GET', path, { token })).body).toEqual({ exists: false, createdAt: null });
    expect((await call('GET', path)).status).toBe(401);

    const code = newCode();
    const made = await call('POST', `/api/families/${CHANNEL}/invites`, { token, body: { codeHash: sha256(code), kind: 'recovery' } });
    expect(made.status).toBe(201);
    expect(made.body).toEqual({ expiresAt: null });
    expect((await call('GET', path, { token })).body).toEqual({ exists: true, createdAt: T0 });

    clock.now += 400 * 24 * 60 * MINUTE;
    for (let i = 0; i < 2; i++) {
      const joined = await join(code);
      expect(joined.status).toBe(201);
      expect(joined.body.via).toBe('recovery');
    }
    const { body } = await call('GET', `/api/families/${CHANNEL}/devices`, { token });
    expect(body.devices.map((d: { via: string }) => d.via)).toEqual(['create', 'recovery', 'recovery']);
    // Invites are separate: making one does not disturb the recovery code.
    await invite(token);
    expect((await call('GET', path, { token })).body.exists).toBe(true);
  });

  it('is replaced by a new one', async () => {
    const { call, family, invite, join, clock } = await start();
    const { token } = await family();
    const old = await invite(token, 'recovery');
    clock.now += MINUTE;
    const current = await invite(token, 'recovery');
    expect((await join(old)).status).toBe(403);
    expect((await join(current)).status).toBe(201);
    expect((await call('GET', `/api/families/${CHANNEL}/recovery`, { token })).body).toEqual({ exists: true, createdAt: T0 + MINUTE });
  });

  it('can be cancelled', async () => {
    const { call, family, invite, join } = await start();
    const { token } = await family();
    const code = await invite(token, 'recovery');
    const path = `/api/families/${CHANNEL}/recovery`;
    expect((await call('DELETE', path)).status).toBe(401);
    const res = await call('DELETE', path, { token });
    expect(res.status).toBe(204);
    expect(res.body).toBeUndefined();
    expect((await call('GET', path, { token })).body).toEqual({ exists: false, createdAt: null });
    expect((await join(code)).status).toBe(403);
    expect((await call('DELETE', path, { token })).status).toBe(204);
  });

  it('still works when the channel has no devices left', async () => {
    const { call, family, invite, join } = await start();
    const { token, deviceId } = await family();
    const path = `/api/families/${CHANNEL}/events`;
    await call('POST', path, { token, body: { events: events(1, 2) } });
    const code = await invite(token, 'recovery');
    expect((await call('DELETE', `/api/families/${CHANNEL}/devices/${deviceId}`, { token })).status).toBe(204);
    expect((await call('GET', path, { token })).status).toBe(401);

    const back = await join(code);
    expect(back.status).toBe(201);
    expect(back.body.via).toBe('recovery');
    expect((await call('GET', path, { token: back.body.token })).body.events).toHaveLength(2);
    // The channel is still there, so it cannot be created over.
    expect((await call('POST', '/api/families', { body: { channel: CHANNEL } })).status).toBe(409);
  });
});

describe('devices', () => {
  it('are listed with how they joined, when they were last seen and which is the caller', async () => {
    const { call, family, invite, join, clock } = await start();
    const first = await family();
    clock.now += MINUTE;
    const second = (await join(await invite(first.token))).body;
    clock.now += MINUTE;
    await call('GET', `/api/families/${CHANNEL}/events`, { token: second.token });

    const path = `/api/families/${CHANNEL}/devices`;
    expect((await call('GET', path, { token: first.token })).body).toEqual({
      devices: [
        { id: first.deviceId, createdAt: T0, lastSeenAt: T0, via: 'create', current: true },
        { id: second.deviceId, createdAt: T0 + MINUTE, lastSeenAt: T0 + 2 * MINUTE, via: 'invite', current: false },
      ],
    });
    const seenBySecond = (await call('GET', path, { token: second.token })).body.devices;
    expect(seenBySecond.map((d: { current: boolean }) => d.current)).toEqual([false, true]);
  });

  it('can remove another device, whose token then stops working', async () => {
    const { call, family, invite, join } = await start();
    const first = await family();
    const second = (await join(await invite(first.token))).body;
    const path = `/api/families/${CHANNEL}/devices`;

    expect((await call('DELETE', `${path}/${second.deviceId}`)).status).toBe(401);
    expect((await call('DELETE', `${path}/${second.deviceId}`, { token: second.token.replace(/.$/, '_') })).status).toBe(401);
    const res = await call('DELETE', `${path}/${second.deviceId}`, { token: first.token });
    expect(res.status).toBe(204);
    const after = await call('GET', `/api/families/${CHANNEL}/events`, { token: second.token });
    expect(after.status).toBe(401);
    expect(after.body).toEqual(error('unauthorized'));
    expect((await call('GET', path, { token: first.token })).body.devices.map((d: { id: string }) => d.id)).toEqual([first.deviceId]);

    const gone = await call('DELETE', `${path}/${second.deviceId}`, { token: first.token });
    expect(gone.status).toBe(404);
    expect(gone.body).toEqual(error('not_found'));
    expect((await call('DELETE', `${path}/not-an-id`, { token: first.token })).status).toBe(400);
  });

  it('can remove themselves, and only within their own channel', async () => {
    const { call, family } = await start();
    const mine = await family();
    const theirs = await family(OTHER_CHANNEL);
    expect((await call('DELETE', `/api/families/${OTHER_CHANNEL}/devices/${theirs.deviceId}`, { token: mine.token })).status).toBe(401);
    expect((await call('DELETE', `/api/families/${CHANNEL}/devices/${theirs.deviceId}`, { token: mine.token })).status).toBe(404);
    expect((await call('DELETE', `/api/families/${CHANNEL}/devices/${mine.deviceId}`, { token: mine.token })).status).toBe(204);
    expect((await call('GET', `/api/families/${CHANNEL}/devices`, { token: mine.token })).status).toBe(401);
    expect((await call('GET', `/api/families/${OTHER_CHANNEL}/devices`, { token: theirs.token })).body.devices).toHaveLength(1);
  });
});

describe('rate limiting', () => {
  it('answers 429 with Retry-After past the limit, until the minute is over', async () => {
    const { call, family, clock } = await start({ requestsPerMinute: 4 });
    const { token } = await family();
    const read = () => call('GET', `/api/families/${CHANNEL}/events`, { token });
    clock.now += 10_000;
    for (let i = 0; i < 3; i++) expect((await read()).status).toBe(200);
    const limited = await read();
    expect(limited.status).toBe(429);
    expect(limited.body).toEqual(error('rate_limited'));
    expect(limited.headers.get('retry-after')).toBe('50');
    // Unknown routes count too; the health check does not.
    expect((await call('GET', '/api/nothing')).status).toBe(429);
    expect((await call('GET', '/api/health')).status).toBe(200);
    clock.now += 49_999;
    expect((await read()).headers.get('retry-after')).toBe('1');
    clock.now += 1;
    expect((await read()).status).toBe(200);
  });

  it('is tighter for creating and joining families', async () => {
    const { call, join, clock } = await start({ requestsPerMinute: 100, joinsPerMinute: 2 });
    const create = (n: number) => call('POST', '/api/families', { body: { channel: String(n).padStart(32, '0') } });
    expect((await create(1)).status).toBe(201);
    expect((await join(newCode(), String(1).padStart(32, '0'))).status).toBe(403);
    const limited = await create(2);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('60');
    expect((await join(newCode(), String(1).padStart(32, '0'))).status).toBe(429);
    // Other calls are still within the general limit.
    expect((await call('GET', `/api/families/${String(1).padStart(32, '0')}/events`)).status).toBe(401);
    clock.now += MINUTE;
    expect((await create(2)).status).toBe(201);
  });

  it('counts per client address, as reported by a trusted proxy', async () => {
    const { call } = await start({ requestsPerMinute: 1 }, { trustProxy: true });
    const from = (ip: string) => call('GET', '/api/nothing', { headers: { 'x-real-ip': ip } });
    expect((await from('203.0.113.1')).status).toBe(404);
    expect((await from('203.0.113.1')).status).toBe(429);
    expect((await from('203.0.113.2')).status).toBe(404);
  });
});

describe('request bodies', () => {
  it('over 256 KB are refused with 413', async () => {
    const { call, family, port } = await start();
    const { token } = await family();
    const path = `/api/families/${CHANNEL}/events`;
    const body = JSON.stringify({ events: [], padding: 'x'.repeat(256 * 1024) });
    const res = await call('POST', path, { token, body });
    expect(res.status).toBe(413);
    expect(res.body).toEqual(error('too_large'));

    // The same without a Content-Length, so it can only be noticed as it arrives.
    const status = await new Promise<number>((resolve, reject) => {
      const req = request({ port, host: '127.0.0.1', path, method: 'POST', headers: { authorization: `Bearer ${token}` } }, (r) => {
        r.resume();
        resolve(r.statusCode ?? 0);
      });
      req.on('error', reject);
      for (let i = 0; i < 300; i++) req.write('x'.repeat(1024));
      req.end();
    });
    expect(status).toBe(413);
    // The connection and the server are fine afterwards.
    expect((await call('POST', path, { token, body: { events: [event(1)] } })).body).toEqual({ seq: 1 });
  });

  it('just under the limit are read', async () => {
    const { call, family } = await start();
    const { token } = await family();
    const body = JSON.stringify({ events: [], padding: 'x'.repeat(250 * 1024) });
    expect((await call('POST', `/api/families/${CHANNEL}/events`, { token, body })).status).toBe(200);
  });
});

describe('requests from other sites', () => {
  it('cannot change anything', async () => {
    const { call, family, port } = await start();
    const { token } = await family();
    const path = `/api/families/${CHANNEL}/events`;
    const body = { events: [event(1)] };
    const own = `http://127.0.0.1:${port}`;

    for (const origin of ['https://evil.example', 'null', `http://localhost:${port}`, 'http://127.0.0.1:1']) {
      const res = await call('POST', path, { token, body, headers: { origin } });
      expect([origin, res.status]).toEqual([origin, 403]);
      expect(res.body).toEqual(error('forbidden'));
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
    expect((await call('DELETE', `/api/families/${CHANNEL}/recovery`, { token, headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect((await call('POST', '/api/families', { body: { channel: OTHER_CHANNEL }, headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect((await call('GET', path, { token })).body.events).toEqual([]);

    expect((await call('POST', path, { token, body, headers: { origin: own } })).status).toBe(200);
    expect((await call('POST', path, { token, body })).status).toBe(200);
    // Reading changes nothing, and other sites cannot see the answer without CORS headers anyway.
    expect((await call('GET', path, { token, headers: { origin: 'https://evil.example' } })).status).toBe(200);
  });

  it('are let in for origins on the allowed list', async () => {
    const { call, family } = await start({}, { allowedOrigins: ['https://friend.example'] });
    const { token } = await family();
    const path = `/api/families/${CHANNEL}/events`;
    const headers = { origin: 'https://friend.example' };

    const res = await call('POST', path, { token, body: { events: [event(1)] }, headers });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe('https://friend.example');
    const preflight = await call('OPTIONS', path, { headers: { ...headers, 'access-control-request-method': 'POST' } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-headers')).toMatch(/authorization/i);
    expect((await call('POST', path, { token, body: { events: [] }, headers: { origin: 'https://evil.example' } })).status).toBe(403);
    const refused = await call('OPTIONS', path, { headers: { origin: 'https://evil.example' } });
    expect(refused.status).toBe(403);
    expect(refused.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('the request log', () => {
  it('has one line per API request with nothing secret in it', async () => {
    const { call, family, invite, join, logs } = await start();
    const { token, deviceId } = await family();
    const code = await invite(token);
    const joined = await join(code);
    await call('POST', `/api/families/${CHANNEL}/events?after=5`, { token, body: { events: [event(1)] } });
    await call('DELETE', `/api/families/${CHANNEL}/devices/${joined.body.deviceId}`, { token });
    await call('GET', `/api/secret-looking-path/${token}`);
    await call('GET', '/api/families/not-a-channel/events');

    const line = (text: string) => expect.stringMatching(new RegExp(`^${text} \\d+\\.\\dms$`));
    expect(logs).toEqual([
      line('POST /api/families 201'),
      line('POST /api/families/c0ffee/invites 201'),
      line('POST /api/families/c0ffee/join 201'),
      line('POST /api/families/c0ffee/events 200'),
      line('DELETE /api/families/c0ffee/devices/:id 204'),
      line('GET /api/\\(unknown\\) 404'),
      line('GET /api/\\(unknown\\) 400'),
    ]);
    const all = logs.join('\n');
    for (const secret of [CHANNEL, token, code, joined.body.token, joined.body.deviceId, deviceId, event(1).id]) {
      expect(all).not.toContain(secret);
    }
  });
});

describe('storage', () => {
  it('survives closing and reopening a database file', async () => {
    const dir = mkdtempSync(joinPath(tmpdir(), 'family-passes-'));
    try {
      const file = joinPath(dir, 'nested', 'family-passes.db');
      const first = await start({}, { store: openStore(file) });
      const { token } = await first.family();
      const recovery = await first.invite(token, 'recovery');
      await first.call('POST', `/api/families/${CHANNEL}/events`, { token, body: { events: events(1, 3) } });
      first.store.close();

      const second = await start({}, { store: openStore(file) });
      const read = await second.call('GET', `/api/families/${CHANNEL}/events?after=1`, { token });
      expect(read.status).toBe(200);
      expect(read.body.events).toEqual(events(2, 2).map((e, i) => ({ seq: i + 2, ...e })));
      expect((await second.call('POST', `/api/families/${CHANNEL}/events`, { token, body: { events: events(3, 2) } })).body).toEqual({ seq: 4 });
      expect((await second.join(recovery)).status).toBe(201);
      expect((await second.call('POST', '/api/families', { body: { channel: CHANNEL } })).status).toBe(409);
      second.store.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps tokens and codes only as hashes, and events only as given', async () => {
    const dir = mkdtempSync(joinPath(tmpdir(), 'family-passes-'));
    try {
      const file = joinPath(dir, 'family-passes.db');
      const { family, invite, join, store } = await start({}, { store: openStore(file) });
      const { token } = await family();
      const code = await invite(token);
      const joined = await join(code);
      const recovery = await invite(token, 'recovery');
      store.close();

      const bytes = Buffer.concat(readdirSync(dir).map((f) => readFileSync(joinPath(dir, f)))).toString('latin1');
      for (const hashed of [token, code, recovery]) expect(bytes).toContain(sha256(hashed));
      for (const secret of [token, code, recovery, joined.body.token]) expect(bytes).not.toContain(secret);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a database from a newer server', async () => {
    const dir = mkdtempSync(joinPath(tmpdir(), 'family-passes-'));
    try {
      const file = joinPath(dir, 'family-passes.db');
      openStore(file).close();
      const db = new DatabaseSync(file);
      db.exec('PRAGMA user_version = 99');
      db.close();
      expect(() => openStore(file)).toThrow(/schema version 99/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('retention', () => {
  it('deletes a channel, with all it holds, after 18 months without activity', async () => {
    const { app, call, family, invite, join, clock } = await start();
    const quiet = await family();
    const busy = await family(OTHER_CHANNEL);
    const recovery = await invite(quiet.token, 'recovery');
    await call('POST', `/api/families/${CHANNEL}/events`, { token: quiet.token, body: { events: events(1, 3) } });

    // 5 June 2028 is 18 months after 5 December 2026.
    clock.now = Date.UTC(2028, 5, 5, 11);
    await call('GET', `/api/families/${OTHER_CHANNEL}/events`, { token: busy.token });
    expect(app.sweep()).toBe(0);
    expect((await call('GET', `/api/families/${CHANNEL}/devices`, { token: quiet.token })).status).toBe(200);

    clock.now = Date.UTC(2028, 5, 5, 13);
    expect(app.sweep()).toBe(1);
    expect((await call('GET', `/api/families/${CHANNEL}/events`, { token: quiet.token })).status).toBe(404);
    expect((await join(recovery)).status).toBe(404);
    expect((await call('GET', `/api/families/${OTHER_CHANNEL}/events`, { token: busy.token })).status).toBe(200);

    // The channel can be made afresh, and starts empty.
    const fresh = await family();
    expect((await call('GET', `/api/families/${CHANNEL}/events`, { token: fresh.token })).body).toEqual({ events: [], more: false });
    expect((await call('GET', `/api/families/${CHANNEL}/recovery`, { token: fresh.token })).body.exists).toBe(false);
    expect(app.sweep()).toBe(0);
  });

  it('counts reading events and joining as activity', async () => {
    const { app, call, family, invite, join, clock } = await start();
    const { token } = await family();
    await family(OTHER_CHANNEL);
    const recovery = await invite(token, 'recovery');
    clock.now = Date.UTC(2027, 11, 1);
    await call('GET', `/api/families/${CHANNEL}/events`, { token });
    clock.now = Date.UTC(2028, 11, 1);
    expect(app.sweep()).toBe(1);
    expect((await join(recovery)).status).toBe(201);
    clock.now = Date.UTC(2030, 4, 1);
    expect(app.sweep()).toBe(0);
    clock.now = Date.UTC(2030, 6, 1);
    expect(app.sweep()).toBe(1);
  });
});
