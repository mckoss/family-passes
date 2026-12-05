// An in-memory stand-in for the family server, for tests: a `fetch` that answers the calls of
// docs/family-protocol.md the way the real server does. It keeps a log of everything it was sent,
// so a test can check what a server gets to see.

import { isObj } from '../store';
import type { JoinedVia, OutEvent } from './api';
import { randomBytes, toBase64Url, toHex } from './codec';
import { sha256Hex } from './crypto';

/** One request as the server received it. */
export interface FakeRequest {
  method: string;
  /** Path and query, e.g. `/api/families/<channel>/events?after=0`. */
  url: string;
  authorization: string | null;
  body: string | null;
}

/** One phone's connection to the fake server, with switches to break it. */
export interface FakeClient {
  fetch: typeof fetch;
  /** While true, requests fail without reaching the server. */
  offline: boolean;
  /** This many of the next requests reach the server, but their answers are lost. */
  loseResponses: number;
}

interface Device {
  id: string;
  tokenHash: string;
  createdAt: number;
  lastSeenAt: number;
  via: JoinedVia;
}

interface Channel {
  devices: Device[];
  invites: { hash: string; expiresAt: number; used: boolean }[];
  recovery: { hash: string; createdAt: number } | null;
  events: OutEvent[];
}

const INVITE_MS = 24 * 60 * 60_000;
const MAX_BODY = 256 * 1024;
const MAX_DATA = 16 * 1024;
const MAX_UPLOAD = 200;
const MAX_EVENTS = 20_000;
const MAX_DEVICES = 20;
const MAX_INVITES = 20;

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const fail = (status: number, code: string, headers?: Record<string, string>): Response =>
  json(status, { error: { code, message: code.replace(/_/g, ' ') } }, headers);
const done = (): Response => new Response(null, { status: 204 });

export class FakeServer {
  /** Every request received, oldest first. */
  readonly log: FakeRequest[] = [];
  /** Most events in one answer. The real server's is 500; tests lower it to exercise paging. */
  pageSize = 500;
  /** When set, the next request is refused with `429` and this many seconds of `Retry-After`. */
  rateLimitNext: number | null = null;

  private readonly channels = new Map<string, Channel>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** A connection for one phone. */
  client(): FakeClient {
    const client: FakeClient = {
      offline: false,
      loseResponses: 0,
      fetch: async (input, init) => {
        if (client.offline) throw new TypeError('Failed to fetch');
        const res = await this.fetch(input, init);
        if (client.loseResponses > 0) {
          client.loseResponses--;
          throw new TypeError('Failed to fetch');
        }
        return res;
      },
    };
    return client;
  }

  /** The server itself, as a `fetch`. */
  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://fake.invalid');
    const method = init?.method ?? 'GET';
    const authorization = new Headers(init?.headers).get('authorization');
    const body = typeof init?.body === 'string' ? init.body : null;
    this.log.push({ method, url: url.pathname + url.search, authorization, body });
    if (this.rateLimitNext !== null) {
      const wait = this.rateLimitNext;
      this.rateLimitNext = null;
      return fail(429, 'rate_limited', { 'retry-after': String(wait) });
    }
    if (body !== null && body.length > MAX_BODY) return fail(413, 'too_large');
    let data: unknown = null;
    if (body !== null) {
      try {
        data = JSON.parse(body);
      } catch {
        return fail(400, 'bad_request');
      }
    }
    return this.route(method, url, authorization, isObj(data) ? data : {});
  };

  private async route(method: string, url: URL, authorization: string | null, body: Record<string, unknown>): Promise<Response> {
    const [api, top, channelId, what, id, ...rest] = url.pathname.split('/').slice(1);
    if (api !== 'api' || rest.length) return fail(404, 'not_found');
    if (top === 'health' && channelId === undefined && method === 'GET') return json(200, { ok: true, version: '0.0.0-fake' });
    if (top !== 'families') return fail(404, 'not_found');

    if (channelId === undefined) {
      if (method !== 'POST') return fail(404, 'not_found');
      const { channel } = body;
      if (typeof channel !== 'string' || !/^[0-9a-f]{32}$/.test(channel)) return fail(400, 'bad_request');
      if (this.channels.has(channel)) return fail(409, 'exists');
      const created: Channel = { devices: [], invites: [], recovery: null, events: [] };
      this.channels.set(channel, created);
      return json(201, await this.addDevice(created, 'create'));
    }

    const channel = this.channels.get(channelId);
    if (!channel) return fail(404, 'not_found');
    const route = `${method} ${what ?? ''}${id === undefined ? '' : '/:id'}`;

    if (route === 'POST join') {
      const hash = typeof body.code === 'string' ? await sha256Hex(body.code) : '';
      const invite = channel.invites.find((i) => i.hash === hash && !i.used && i.expiresAt > this.now());
      if (!invite && channel.recovery?.hash !== hash) return fail(403, 'invalid_invite');
      if (channel.devices.length >= MAX_DEVICES) return fail(409, 'too_many_devices');
      if (invite) invite.used = true;
      const via = invite ? 'invite' : 'recovery';
      return json(201, { ...(await this.addDevice(channel, via)), via });
    }

    const tokenHash = authorization?.startsWith('Bearer ') ? await sha256Hex(authorization.slice(7)) : '';
    const device = channel.devices.find((d) => d.tokenHash === tokenHash);
    if (!device) return fail(401, 'unauthorized');

    switch (route) {
      case 'POST invites': {
        const { codeHash, kind } = body;
        if (typeof codeHash !== 'string' || !/^[0-9a-f]{64}$/.test(codeHash)) return fail(400, 'bad_request');
        if (kind === 'recovery') {
          channel.recovery = { hash: codeHash, createdAt: this.now() };
          return json(201, { expiresAt: null });
        }
        if (kind !== 'invite') return fail(400, 'bad_request');
        channel.invites = channel.invites.filter((i) => !i.used && i.expiresAt > this.now()).slice(1 - MAX_INVITES);
        const expiresAt = this.now() + INVITE_MS;
        channel.invites.push({ hash: codeHash, expiresAt, used: false });
        return json(201, { expiresAt });
      }
      case 'GET recovery':
        return json(200, { exists: !!channel.recovery, createdAt: channel.recovery?.createdAt ?? null });
      case 'DELETE recovery':
        channel.recovery = null;
        return done();
      case 'GET events': {
        const after = Number(url.searchParams.get('after') ?? '0');
        if (!Number.isSafeInteger(after) || after < 0) return fail(400, 'bad_request');
        device.lastSeenAt = this.now();
        const events = channel.events.slice(after, after + this.pageSize).map((e, i) => ({ seq: after + i + 1, ...e }));
        return json(200, { events, more: after + events.length < channel.events.length });
      }
      case 'POST events': {
        const { events } = body;
        if (!Array.isArray(events) || events.length > MAX_UPLOAD) return fail(400, 'bad_request');
        const fresh: OutEvent[] = [];
        for (const e of events) {
          if (!isObj(e) || typeof e.id !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(e.id)) return fail(400, 'bad_request');
          if (typeof e.data !== 'string') return fail(400, 'bad_request');
          if (e.data.length > MAX_DATA) return fail(413, 'too_large');
          const { id, data } = e;
          if (![...channel.events, ...fresh].some((x) => x.id === id)) fresh.push({ id, data });
        }
        if (channel.events.length + fresh.length > MAX_EVENTS) return fail(409, 'channel_full');
        channel.events.push(...fresh);
        device.lastSeenAt = this.now();
        return json(200, { seq: channel.events.length });
      }
      case 'GET devices':
        return json(200, {
          devices: channel.devices.map((d) => ({ id: d.id, createdAt: d.createdAt, lastSeenAt: d.lastSeenAt, via: d.via, current: d === device })),
        });
      case 'DELETE devices/:id': {
        if (!channel.devices.some((d) => d.id === id)) return fail(404, 'not_found');
        channel.devices = channel.devices.filter((d) => d.id !== id);
        return done();
      }
      default:
        return fail(404, 'not_found');
    }
  }

  private async addDevice(channel: Channel, via: JoinedVia): Promise<{ deviceId: string; token: string }> {
    const token = toBase64Url(randomBytes(32));
    const device: Device = { id: toHex(randomBytes(6)), tokenHash: await sha256Hex(token), createdAt: this.now(), lastSeenAt: this.now(), via };
    channel.devices.push(device);
    return { deviceId: device.id, token };
  }
}
