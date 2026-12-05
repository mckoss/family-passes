// The server calls of docs/family-protocol.md, typed. Nothing here knows about passes or keys:
// the server is only ever given channel IDs, hashes, codes, encrypted events and encrypted photos.

import { isObj } from '../store';

/**
 * A call that didn't succeed. `status` is the HTTP status and `code` the server's `error.code`
 * (`unauthorized`, `invalid_invite`, `rate_limited`, …). A request that got no answer at all has
 * status 0 and code `network`; an answer that isn't what the protocol says has code `bad_response`.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** Seconds to wait before trying again, when the server said so (`Retry-After`). */
  readonly retryAfter: number | null;

  constructor(status: number, code: string, message: string, retryAfter: number | null = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

/** A device's credentials for its family's channel. */
export interface Session {
  channel: string;
  token: string;
}

export type InviteKind = 'invite' | 'recovery';
export type JoinedVia = 'create' | InviteKind;

/** An encrypted event as uploaded: `id` makes a retry safe, `data` is the encrypted op. */
export interface OutEvent {
  id: string;
  data: string;
}

/** An event as stored: `seq` numbers the channel's events from 1. */
export interface StoredEvent extends OutEvent {
  seq: number;
}

export interface DeviceInfo {
  id: string;
  createdAt: number;
  lastSeenAt: number;
  via: JoinedVia;
  /** The device that asked. */
  current: boolean;
}

/** An encrypted photo the server holds. */
export interface BlobInfo {
  id: string;
  /** Bytes, as stored. */
  size: number;
}

/** What the family's channel holds of its allowance, in bytes: events and photos together. */
export interface Usage {
  used: number;
  limit: number;
}

export interface FamilyApi {
  health(): Promise<{ ok: boolean; version: string }>;
  /** Make the channel and its first device. */
  createFamily(channel: string): Promise<{ deviceId: string; token: string }>;
  /** Register the hash of an invite or recovery code. `expiresAt` is null for a recovery code. */
  createInvite(session: Session, codeHash: string, kind: InviteKind): Promise<{ expiresAt: number | null }>;
  /** Trade an invite or recovery code for a new device. */
  join(channel: string, code: string): Promise<{ deviceId: string; token: string; via: InviteKind }>;
  recovery(session: Session): Promise<{ exists: boolean; createdAt: number | null }>;
  cancelRecovery(session: Session): Promise<void>;
  /** Events after `after`, oldest first. `more` says there are further ones to ask for. */
  events(session: Session, after: number): Promise<{ events: StoredEvent[]; more: boolean }>;
  /** Store events. Ones whose `id` the channel already has are ignored. Returns the channel's latest seq. */
  postEvents(session: Session, events: OutEvent[]): Promise<{ seq: number }>;
  devices(session: Session): Promise<DeviceInfo[]>;
  removeDevice(session: Session, id: string): Promise<void>;
  /** The encrypted photos the family has stored, oldest first, and how much room is used. */
  blobs(session: Session): Promise<{ blobs: BlobInfo[] } & Usage>;
  /** Store an encrypted photo under `id`. One already there is left as it is. */
  putBlob(session: Session, id: string, bytes: Uint8Array): Promise<void>;
  /** The encrypted photo stored under `id`. Fails with `not_found` if there is none. */
  getBlob(session: Session, id: string): Promise<Uint8Array>;
  /** Delete the photo stored under `id`, if there is one. */
  deleteBlob(session: Session, id: string): Promise<void>;
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isNumOrNull = (v: unknown): v is number | null => v === null || isNum(v);
const isVia = (v: unknown): v is JoinedVia => v === 'create' || v === 'invite' || v === 'recovery';
/** A new device's ID and token. The ID goes into every op the phone sends, so its form matters. */
const isRegistration = (o: Record<string, unknown>): boolean =>
  isStr(o.deviceId) && /^[0-9a-f]{12}$/.test(o.deviceId) && isStr(o.token) && o.token !== '';

/**
 * A client for the server at `base` (`''` for the app's own origin). It makes each request once:
 * retrying is up to the caller.
 */
export function familyApi(fetchFn: typeof fetch, base: string): FamilyApi {
  /** One request. `body` is sent as JSON, or as it is when it is bytes. Throws for no answer; any answer is returned. */
  async function send(method: string, path: string, session: Session | null, body?: unknown): Promise<Response> {
    const bytes = body instanceof Uint8Array;
    try {
      // `fetchFn` is called bare, never as a method: a browser's fetch refuses any `this` but the window.
      return await fetchFn(`${base}/api${path}`, {
        method,
        cache: 'no-store',
        headers: {
          ...(body === undefined ? {} : { 'content-type': bytes ? 'application/octet-stream' : 'application/json' }),
          ...(session ? { authorization: `Bearer ${session.token}` } : {}),
        },
        ...(body === undefined ? {} : { body: bytes ? new Uint8Array(body) : JSON.stringify(body) }),
      });
    } catch {
      throw new ApiError(0, 'network', 'The server could not be reached');
    }
  }

  /** The error an unsuccessful answer stands for. */
  function failure(res: Response, data: unknown): ApiError {
    const error = isObj(data) && isObj(data.error) ? data.error : {};
    const code = isStr(error.code) ? error.code : 'bad_response';
    const message = isStr(error.message) ? error.message : `HTTP ${res.status}`;
    const wait = Number(res.headers.get('retry-after') ?? NaN);
    return new ApiError(res.status, code, message, wait >= 0 ? wait : null);
  }

  async function call(method: string, path: string, session: Session | null, body?: unknown): Promise<unknown> {
    const res = await send(method, path, session, body);
    if (res.status === 204) return null;
    const data: unknown = await res.json().catch(() => null);
    if (res.ok) return data;
    throw failure(res, data);
  }

  /** The answer as an object, once `ok` has checked its fields. */
  function checked<T>(data: unknown, ok: (o: Record<string, unknown>) => boolean): T {
    if (!isObj(data) || !ok(data)) throw new ApiError(200, 'bad_response', 'The server gave an answer this app doesn’t understand');
    return data as T;
  }

  const family = (s: Session) => `/families/${s.channel}`;
  const isEvent = (e: unknown) => isObj(e) && Number.isSafeInteger(e.seq) && isStr(e.id) && isStr(e.data);
  const isBlob = (b: unknown) => isObj(b) && isStr(b.id) && isNum(b.size);
  const blob = (s: Session, id: string) => `${family(s)}/blobs/${encodeURIComponent(id)}`;
  const isDevice = (d: unknown) => isObj(d) && isStr(d.id) && isNum(d.createdAt) && isNum(d.lastSeenAt) && isVia(d.via) && isBool(d.current);

  return {
    async health() {
      return checked(await call('GET', '/health', null), (o) => isBool(o.ok) && isStr(o.version));
    },
    async createFamily(channel) {
      return checked(await call('POST', '/families', null, { channel }), isRegistration);
    },
    async createInvite(session, codeHash, kind) {
      return checked(await call('POST', `${family(session)}/invites`, session, { codeHash, kind }), (o) => isNumOrNull(o.expiresAt));
    },
    async join(channel, code) {
      const joined = await call('POST', `/families/${channel}/join`, null, { code });
      return checked(joined, (o) => isRegistration(o) && (o.via === 'invite' || o.via === 'recovery'));
    },
    async recovery(session) {
      return checked(await call('GET', `${family(session)}/recovery`, session), (o) => isBool(o.exists) && isNumOrNull(o.createdAt));
    },
    async cancelRecovery(session) {
      await call('DELETE', `${family(session)}/recovery`, session);
    },
    async events(session, after) {
      const page = await call('GET', `${family(session)}/events?after=${after}`, session);
      return checked(page, (o) => Array.isArray(o.events) && o.events.every(isEvent) && isBool(o.more));
    },
    async postEvents(session, events) {
      return checked(await call('POST', `${family(session)}/events`, session, { events }), (o) => isNum(o.seq));
    },
    async devices(session) {
      const list = await call('GET', `${family(session)}/devices`, session);
      return checked<{ devices: DeviceInfo[] }>(list, (o) => Array.isArray(o.devices) && o.devices.every(isDevice)).devices;
    },
    async removeDevice(session, id) {
      await call('DELETE', `${family(session)}/devices/${encodeURIComponent(id)}`, session);
    },
    async blobs(session) {
      const list = await call('GET', `${family(session)}/blobs`, session);
      return checked(list, (o) => Array.isArray(o.blobs) && o.blobs.every(isBlob) && isNum(o.used) && isNum(o.limit));
    },
    async putBlob(session, id, bytes) {
      await call('PUT', blob(session, id), session, bytes);
    },
    async getBlob(session, id) {
      const res = await send('GET', blob(session, id), session);
      if (!res.ok) throw failure(res, await res.json().catch(() => null));
      try {
        return new Uint8Array(await res.arrayBuffer());
      } catch {
        throw new ApiError(0, 'network', 'The server could not be reached'); // cut off part way
      }
    },
    async deleteBlob(session, id) {
      await call('DELETE', blob(session, id), session);
    },
  };
}
