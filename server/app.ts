// The HTTP handler: the family sync API of docs/family-protocol.md under /api, and the built site
// for everything else. The clock and every limit can be replaced, which is how the tests reach
// the edges.

import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Store } from './db.ts';
import { clientAddress, rateLimiter } from './ratelimit.ts';
import { createStatic } from './static.ts';

export interface Limits {
  /** Largest request body, in bytes. */
  bodyBytes: number;
  /** Longest `data` of one event, in characters of base64url. */
  dataChars: number;
  /** Most events in one upload. */
  uploadEvents: number;
  /** Most events in one response. */
  pageEvents: number;
  /** Most events in a channel. */
  channelEvents: number;
  /** Most devices in a channel. */
  devices: number;
  /** Most outstanding invites in a channel. */
  invites: number;
  inviteLifeMs: number;
  /** A channel with no activity for this long is deleted. */
  retentionMonths: number;
  /** Requests per client address per minute. */
  requestsPerMinute: number;
  /** Of those, how many may create or join a family. */
  joinsPerMinute: number;
}

export const DEFAULT_LIMITS: Limits = {
  bodyBytes: 256 * 1024,
  dataChars: 16 * 1024,
  uploadEvents: 200,
  pageEvents: 500,
  channelEvents: 20_000,
  devices: 20,
  invites: 20,
  inviteLifeMs: 24 * 60 * 60_000,
  retentionMonths: 18,
  requestsPerMinute: 120,
  joinsPerMinute: 10,
};

export interface AppOptions {
  store: Store;
  /** Directory of the built site. */
  staticDir: string;
  /** Reported by /api/health. */
  version: string;
  now?: () => number;
  limits?: Partial<Limits>;
  trustProxy?: boolean;
  /** Origins other than the server's own whose pages may call the API. */
  allowedOrigins?: string[];
  /** Receives one line per API request. */
  log?: (line: string) => void;
}

export interface App {
  handler: (req: IncomingMessage, res: ServerResponse) => void;
  /** Applies the retention rule. Returns the number of channels deleted. */
  sweep: () => number;
}

interface Reply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

interface Call {
  channel: string;
  /** The caller's device ID; empty on calls that need no token. */
  device: string;
  body: unknown;
  /** The last path segment of calls on one item. */
  id: string;
  query: URLSearchParams;
}

interface Route {
  method: 'GET' | 'POST' | 'DELETE';
  /** The path segment after the channel. */
  resource: string;
  auth: boolean;
  /** Whether a further segment names one item. */
  item?: true;
  /** Counts against the tighter rate limit as well. */
  strict?: true;
  run: (call: Call) => Reply;
}

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly headers?: Record<string, string>;

  constructor(status: number, code: string, message: string, headers?: Record<string, string>) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

const badRequest = (message: string) => new HttpError(400, 'bad_request', message);
const notFound = (message: string) => new HttpError(404, 'not_found', message);
const tooLarge = (message: string) => new HttpError(413, 'too_large', message);

const MINUTE = 60_000;
const CHANNEL_ID = /^[0-9a-f]{32}$/;
const DEVICE_ID = /^[0-9a-f]{12}$/;
const SHA256 = /^[0-9a-f]{64}$/;
/** 16 bytes as base64url: an invite or recovery code, or an event's id. */
const CODE = /^[A-Za-z0-9_-]{22}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const BEARER = /^Bearer ([A-Za-z0-9_-]{43})$/i;
const FAMILY_PATH = /^\/api\/families\/([^/]+)\/([a-z]+)(?:\/([^/]+))?$/;

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
/** A new device's ID and token; only the token's hash is kept. */
const newDevice = () => ({ id: randomBytes(6).toString('hex'), token: randomBytes(32).toString('base64url') });

function monthsBefore(time: number, months: number): number {
  const d = new Date(time);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.getTime();
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** The string at `key` of a JSON body, which must match `pattern`. */
function field(body: unknown, key: string, pattern: RegExp): string {
  const v = isRecord(body) ? body[key] : undefined;
  if (typeof v !== 'string' || !pattern.test(v)) throw badRequest(`"${key}" is missing or not in the expected form.`);
  return v;
}

/** Reads a JSON body of at most `limit` bytes. Anything beyond that is discarded as it arrives. */
function readJson(req: IncomingMessage, limit: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const refuse = () => {
      req.removeAllListeners('data');
      req.resume();
      reject(tooLarge(`The request body is larger than ${limit} bytes.`));
    };
    if (Number(req.headers['content-length']) > limit) return refuse();
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) refuse();
      else chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(badRequest('The request body is not valid JSON.'));
      }
    });
    // The client went away mid-body; whatever is answered will not be read.
    req.on('error', () => reject(badRequest('The request body did not arrive.')));
  });
}

export function createApp(options: AppOptions): App {
  const { store, version } = options;
  const now = options.now ?? Date.now;
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const log = options.log ?? (() => {});
  const allowedOrigins = new Set(options.allowedOrigins);
  const requests = rateLimiter(limits.requestsPerMinute, MINUTE);
  const joins = rateLimiter(limits.joinsPerMinute, MINUTE);
  const serveStatic = createStatic(options.staticDir);

  const routes: Route[] = [
    {
      method: 'POST',
      resource: 'invites',
      auth: true,
      run({ channel, body }) {
        const codeHash = field(body, 'codeHash', SHA256);
        const kind = field(body, 'kind', /^(invite|recovery)$/) as 'invite' | 'recovery';
        const expiresAt = kind === 'invite' ? now() + limits.inviteLifeMs : null;
        store.putInvite(channel, codeHash, kind, now(), expiresAt, limits.invites);
        return { status: 201, body: { expiresAt } };
      },
    },
    {
      method: 'POST',
      resource: 'join',
      auth: false,
      strict: true,
      run({ channel, body }) {
        const { id, token } = newDevice();
        const via = store.join(channel, sha256(field(body, 'code', CODE)), { id, tokenHash: sha256(token) }, now(), limits.devices);
        if (via === 'invalid_invite') {
          throw new HttpError(403, via, 'This code is not valid for this family. It may have expired or been used.');
        }
        if (via === 'too_many_devices') throw new HttpError(409, via, `This family already has ${limits.devices} devices.`);
        return { status: 201, body: { deviceId: id, token, via } };
      },
    },
    {
      method: 'GET',
      resource: 'recovery',
      auth: true,
      run({ channel }) {
        const createdAt = store.recoveryCreatedAt(channel);
        return { status: 200, body: { exists: createdAt !== null, createdAt } };
      },
    },
    {
      method: 'DELETE',
      resource: 'recovery',
      auth: true,
      run({ channel }) {
        store.deleteRecovery(channel);
        return { status: 204 };
      },
    },
    {
      method: 'GET',
      resource: 'events',
      auth: true,
      run({ channel, device, query }) {
        const after = query.get('after') ?? '0';
        if (!/^\d+$/.test(after) || !Number.isSafeInteger(Number(after))) {
          throw badRequest('"after" must be a whole number, 0 or more.');
        }
        store.touch(channel, device, now());
        // One more than a page, to learn whether there are more without a second query.
        const events = store.eventsAfter(channel, Number(after), limits.pageEvents + 1);
        return { status: 200, body: { events: events.slice(0, limits.pageEvents), more: events.length > limits.pageEvents } };
      },
    },
    {
      method: 'POST',
      resource: 'events',
      auth: true,
      run({ channel, device, body }) {
        const list = isRecord(body) ? body.events : undefined;
        if (!Array.isArray(list)) throw badRequest('"events" must be a list.');
        if (list.length > limits.uploadEvents) throw tooLarge(`One upload can hold at most ${limits.uploadEvents} events.`);
        const events = list.map((e: unknown) => {
          const id = field(e, 'id', CODE);
          if (isRecord(e) && typeof e.data === 'string' && e.data.length > limits.dataChars) {
            throw tooLarge(`The data of one event can be at most ${limits.dataChars} characters.`);
          }
          return { id, data: field(e, 'data', BASE64URL) };
        });
        store.touch(channel, device, now());
        const seq = store.addEvents(channel, events, now(), limits.channelEvents);
        if (seq === null) throw new HttpError(409, 'channel_full', `This family has reached ${limits.channelEvents} events.`);
        return { status: 200, body: { seq } };
      },
    },
    {
      method: 'GET',
      resource: 'devices',
      auth: true,
      run({ channel, device }) {
        return { status: 200, body: { devices: store.devices(channel).map((d) => ({ ...d, current: d.id === device })) } };
      },
    },
    {
      method: 'DELETE',
      resource: 'devices',
      auth: true,
      item: true,
      run({ channel, id }) {
        if (!DEVICE_ID.test(id)) throw badRequest('That is not a device ID.');
        if (!store.deleteDevice(channel, id)) throw notFound('This family has no such device.');
        return { status: 204 };
      },
    },
  ];

  function createFamily(body: unknown): Reply {
    const channel = field(body, 'channel', CHANNEL_ID);
    const { id, token } = newDevice();
    if (!store.createChannel(channel, { id, tokenHash: sha256(token) }, now())) {
      throw new HttpError(409, 'exists', 'This family already exists.');
    }
    return { status: 201, body: { deviceId: id, token } };
  }

  /** True for a request made by a page of some other site, which must not change anything here. */
  function foreign(req: IncomingMessage): boolean {
    const { origin, host } = req.headers;
    if (origin === undefined || allowedOrigins.has(origin)) return false;
    return !URL.canParse(origin) || new URL(origin).host !== host?.toLowerCase();
  }

  /** `route` is told what to call this request in the log once that is known. */
  async function answer(req: IncomingMessage, path: string, query: URLSearchParams, route: (name: string) => void): Promise<Reply> {
    const method = req.method ?? '';
    if (method === 'GET' && path === '/api/health') {
      route(path);
      return { status: 200, body: { ok: true, version } };
    }
    const creating = method === 'POST' && path === '/api/families';
    const match = FAMILY_PATH.exec(path);
    const found = match
      ? routes.find((r) => r.method === method && r.resource === match[2] && Boolean(r.item) === (match[3] !== undefined))
      : undefined;

    const address = clientAddress(req.headers, req.socket.remoteAddress, options.trustProxy ?? false);
    const wait = Math.max(requests.hit(address, now()), creating || found?.strict ? joins.hit(address, now()) : 0);
    if (wait > 0) {
      throw new HttpError(429, 'rate_limited', 'Too many requests. Try again shortly.', { 'Retry-After': String(wait) });
    }
    if (method !== 'GET' && foreign(req)) throw new HttpError(403, 'forbidden', 'This request came from another site.');

    if (creating) {
      route(path);
      return createFamily(await readJson(req, limits.bodyBytes));
    }
    if (!match || !found) throw notFound('There is no such call.');
    const channel = match[1];
    if (!CHANNEL_ID.test(channel)) throw badRequest('That is not a channel ID.');
    route(`/api/families/${channel.slice(0, 6)}/${found.resource}${found.item ? '/:id' : ''}`);
    if (!store.hasChannel(channel)) throw notFound('There is no such family.');

    let device = '';
    if (found.auth) {
      const token = BEARER.exec(req.headers.authorization ?? '')?.[1];
      device = (token && store.deviceForToken(channel, sha256(token))) || '';
      if (!device) throw new HttpError(401, 'unauthorized', 'This device is not part of this family.');
    }
    const body = method === 'POST' ? await readJson(req, limits.bodyBytes) : undefined;
    return found.run({ channel, device, body, id: match[3] ?? '', query });
  }

  async function api(req: IncomingMessage, res: ServerResponse, path: string, query: URLSearchParams): Promise<void> {
    const started = performance.now();
    let route = '/api/(unknown)';
    let reply: Reply;
    try {
      reply = await answer(req, path, query, (name) => (route = name));
    } catch (err) {
      if (err instanceof HttpError) {
        reply = { status: err.status, body: { error: { code: err.code, message: err.message } }, headers: err.headers };
      } else {
        console.error(err);
        reply = { status: 500, body: { error: { code: 'internal', message: 'Something went wrong on the server.' } } };
      }
    }
    const json = reply.body === undefined ? undefined : JSON.stringify(reply.body);
    res.writeHead(reply.status, {
      'Cache-Control': 'no-store',
      ...(json === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json) }),
      ...reply.headers,
    });
    res.end(json);
    log(`${req.method} ${route} ${reply.status} ${(performance.now() - started).toFixed(1)}ms`);
  }

  /**
   * Lets pages of an allowed origin call the API from a browser. Returns true when the request was
   * a preflight, which is answered here.
   */
  function cors(req: IncomingMessage, res: ServerResponse): boolean {
    const { origin } = req.headers;
    if (origin === undefined || !allowedOrigins.has(origin)) return false;
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Expose-Headers', 'Retry-After');
    res.setHeader('Vary', 'Origin');
    if (req.method !== 'OPTIONS') return false;
    res.writeHead(204, {
      'Access-Control-Allow-Methods': 'GET, POST, DELETE',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '600',
    });
    res.end();
    return true;
  }

  return {
    handler(req, res) {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      const target = req.url ?? '/';
      const q = target.indexOf('?');
      const path = q < 0 ? target : target.slice(0, q);
      if (path !== '/api' && !path.startsWith('/api/')) void serveStatic(req, res, target);
      else if (!cors(req, res)) void api(req, res, path, new URLSearchParams(q < 0 ? '' : target.slice(q + 1)));
    },

    sweep: () => store.sweep(monthsBefore(now(), limits.retentionMonths), now()),
  };
}
