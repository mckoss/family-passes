import { beforeEach, describe, expect, it } from 'vitest';
import { ApiError, familyApi, type FamilyApi, type Session } from './api';
import { newCode, newEventId, sha256Hex } from './crypto';
import { FakeServer } from './fakeserver';

const CHANNEL = '0123456789abcdef0123456789abcdef';

let clock: number;
let server: FakeServer;
let api: FamilyApi;

beforeEach(() => {
  clock = Date.parse('2026-12-03T18:00:00Z');
  server = new FakeServer(() => clock);
  api = familyApi(server.fetch, '');
});

/** The error a call fails with. */
async function failure(call: Promise<unknown>): Promise<ApiError> {
  const err = await call.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ApiError);
  return err as ApiError;
}

async function family(): Promise<Session> {
  const { token } = await api.createFamily(CHANNEL);
  return { channel: CHANNEL, token };
}

describe('family API client', () => {
  it('reports the server’s health', async () => {
    expect(await api.health()).toEqual({ ok: true, version: '0.0.0-fake' });
    expect(server.log).toEqual([{ method: 'GET', url: '/api/health', authorization: null, body: null }]);
  });

  it('creates a family, once', async () => {
    const first = await api.createFamily(CHANNEL);
    expect(first.deviceId).toMatch(/^[0-9a-f]{12}$/);
    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(server.log[0]).toEqual({ method: 'POST', url: '/api/families', authorization: null, body: JSON.stringify({ channel: CHANNEL }) });
    expect(await failure(api.createFamily(CHANNEL))).toMatchObject({ status: 409, code: 'exists' });
    expect(await failure(api.createFamily('nope'))).toMatchObject({ status: 400, code: 'bad_request' });
  });

  it('invites a second device, which then shares the channel', async () => {
    const mike = await family();
    const code = newCode();
    const { expiresAt } = await api.createInvite(mike, await sha256Hex(code), 'invite');
    expect(expiresAt).toBe(clock + 24 * 60 * 60_000);
    const joined = await api.join(CHANNEL, code);
    expect(joined.via).toBe('invite');
    const debbie: Session = { channel: CHANNEL, token: joined.token };

    expect(await api.postEvents(mike, [{ id: newEventId(), data: 'AAAA' }])).toEqual({ seq: 1 });
    expect(await api.events(debbie, 0)).toEqual({ events: [{ seq: 1, id: expect.any(String), data: 'AAAA' }], more: false });
    expect(await api.events(debbie, 1)).toEqual({ events: [], more: false });
    expect(server.log.at(-1)).toMatchObject({ url: `/api/families/${CHANNEL}/events?after=1`, authorization: `Bearer ${joined.token}` });

    const devices = await api.devices(debbie);
    expect(devices.map((d) => [d.via, d.current])).toEqual([
      ['create', false],
      ['invite', true],
    ]);
    await api.removeDevice(mike, joined.deviceId);
    expect(await failure(api.events(debbie, 0))).toMatchObject({ status: 401, code: 'unauthorized' });
    expect(await failure(api.removeDevice(mike, joined.deviceId))).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('refuses a wrong, used or expired invite, and an unknown family', async () => {
    const mike = await family();
    const code = newCode();
    await api.createInvite(mike, await sha256Hex(code), 'invite');
    expect(await failure(api.join(CHANNEL, newCode()))).toMatchObject({ status: 403, code: 'invalid_invite' });
    await api.join(CHANNEL, code);
    expect(await failure(api.join(CHANNEL, code))).toMatchObject({ status: 403, code: 'invalid_invite' });
    const late = newCode();
    await api.createInvite(mike, await sha256Hex(late), 'invite');
    clock += 24 * 60 * 60_000;
    expect(await failure(api.join(CHANNEL, late))).toMatchObject({ status: 403, code: 'invalid_invite' });
    expect(await failure(api.join('f'.repeat(32), code))).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('keeps one recovery code, reusable until cancelled', async () => {
    const mike = await family();
    expect(await api.recovery(mike)).toEqual({ exists: false, createdAt: null });
    const code = newCode();
    expect(await api.createInvite(mike, await sha256Hex(code), 'recovery')).toEqual({ expiresAt: null });
    expect(await api.recovery(mike)).toEqual({ exists: true, createdAt: clock });
    clock += 400 * 86_400_000;
    expect((await api.join(CHANNEL, code)).via).toBe('recovery');
    expect((await api.join(CHANNEL, code)).via).toBe('recovery');
    await api.cancelRecovery(mike);
    expect(await api.recovery(mike)).toEqual({ exists: false, createdAt: null });
    expect(await failure(api.join(CHANNEL, code))).toMatchObject({ code: 'invalid_invite' });
  });

  it('stores an event once however often it is uploaded, and pages what it returns', async () => {
    const mike = await family();
    const events = Array.from({ length: 5 }, (_, i) => ({ id: newEventId(), data: `AAA${i}` }));
    expect(await api.postEvents(mike, events.slice(0, 3))).toEqual({ seq: 3 });
    expect(await api.postEvents(mike, events)).toEqual({ seq: 5 });
    server.pageSize = 2;
    const first = await api.events(mike, 0);
    expect(first).toMatchObject({ events: [{ seq: 1 }, { seq: 2 }], more: true });
    expect(await api.events(mike, 4)).toMatchObject({ events: [{ seq: 5, data: 'AAA4' }], more: false });
    const tooBig = { id: newEventId(), data: 'A'.repeat(16 * 1024 + 1) };
    expect(await failure(api.postEvents(mike, [tooBig]))).toMatchObject({ status: 413, code: 'too_large' });
    expect(await failure(api.events(mike, -1))).toMatchObject({ status: 400, code: 'bad_request' });
  });

  it('turns a request that got no answer into a network error', async () => {
    const client = server.client();
    client.offline = true;
    expect(await failure(familyApi(client.fetch, '').health())).toMatchObject({ status: 0, code: 'network', retryAfter: null });
    expect(server.log).toEqual([]);
  });

  it('passes on how long the server asks to wait', async () => {
    server.rateLimitNext = 30;
    expect(await failure(api.health())).toMatchObject({ status: 429, code: 'rate_limited', retryAfter: 30 });
    expect(await api.health()).toMatchObject({ ok: true });
  });

  it('rejects answers that aren’t the protocol’s', async () => {
    const answers = (status: number, body: string): typeof fetch => async () => new Response(body, { status });
    expect(await failure(familyApi(answers(200, '<html>Sign in to the Wi-Fi</html>'), '').health())).toMatchObject({ code: 'bad_response' });
    expect(await failure(familyApi(answers(200, '{"ok":"yes"}'), '').health())).toMatchObject({ code: 'bad_response' });
    const oddId = familyApi(answers(201, '{"deviceId":"DEVICE","token":"t"}'), '');
    expect(await failure(oddId.createFamily(CHANNEL))).toMatchObject({ code: 'bad_response' });
    expect(await failure(familyApi(answers(502, 'Bad gateway'), '').health())).toMatchObject({ status: 502, code: 'bad_response' });
  });

  it('calls fetch bare and puts the base in front of the path', async () => {
    const seen: unknown[] = [];
    const fetchFn = function (this: unknown, input: RequestInfo | URL) {
      seen.push(this, input);
      return Promise.resolve(new Response('{"ok":true,"version":"1.2.3"}'));
    } as typeof fetch;
    await familyApi(fetchFn, 'https://passes.example').health();
    expect(seen).toEqual([undefined, 'https://passes.example/api/health']);
  });
});

describe('photos', () => {
  const ID = 'AAAAAAAAAAAAAAAAAAAAAA';
  const bytes = Uint8Array.of(0, 255, 1, 2, 3);

  it('stores, lists, reads back and deletes encrypted photos', async () => {
    const session = await family();
    await api.putBlob(session, ID, bytes);
    expect(server.log.at(-1)).toMatchObject({ method: 'PUT', url: `/api/families/${CHANNEL}/blobs/${ID}`, body: null, bytes });
    // Sent again, it changes nothing: that is what makes a retry safe.
    await api.putBlob(session, ID, Uint8Array.of(9));
    expect(await api.getBlob(session, ID)).toEqual(bytes);
    expect(await api.blobs(session)).toEqual({ blobs: [{ id: ID, size: 5 }], used: 5, limit: 25 * 1024 * 1024 });
    await api.deleteBlob(session, ID);
    await api.deleteBlob(session, ID);
    expect(await failure(api.getBlob(session, ID))).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('reports a full family, an oversized photo and a stranger', async () => {
    const session = await family();
    server.storageLimit = 4;
    expect(await failure(api.putBlob(session, ID, bytes))).toMatchObject({ status: 409, code: 'storage_full' });
    expect(await failure(api.putBlob(session, ID, new Uint8Array(512 * 1024 + 1)))).toMatchObject({ status: 413, code: 'too_large' });
    expect(await failure(api.blobs({ ...session, token: 'nope' }))).toMatchObject({ status: 401 });
    expect(await failure(api.getBlob({ ...session, token: 'nope' }, ID))).toMatchObject({ status: 401 });
  });
});
