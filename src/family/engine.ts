// Family sync, as the app sees it: join a family, then tell the engine whenever the passes change
// and ask it to sync whenever seems a good moment. The engine keeps its own record (under one
// storage key) of what the family's channel holds and what is still waiting to be sent, encrypts
// everything before it leaves the phone, and merges what other phones sent into the app's passes.
//
// Nothing here touches the DOM, timers or globals: the network, storage, clock and the app's passes
// are all handed in.

import type { Pass } from '../passes';
import { cleanUser, isObj, time } from '../store';
import { ApiError, familyApi, type FamilyApi, type InviteKind, type JoinedVia, type OutEvent, type Session, type Usage } from './api';
import {
  CryptoError,
  decryptBlob,
  decryptOp,
  deriveKeys,
  encryptBlob,
  encryptOp,
  newCode,
  newEventId,
  newFamilyKey,
  sha256Hex,
  type FamilyKeys,
} from './crypto';
import { applyOp, diffOps, own, readOp, type DeviceNames, type FamilyState, type Op, type Shadow, type Tombstones } from './ops';

/** Where the engine keeps its state. */
export const FAMILY_STORAGE_KEY = 'family.v1';

/**
 * Where the app keeps the passes' photos on this phone. The engine reads them to share them and
 * adds the ones other phones shared; throwing away a photo no pass uses any more is the app's job.
 */
export interface PhotoStore {
  /** The IDs of the photos kept on this phone. */
  list(): Promise<string[]>;
  /** A photo's bytes, or null if this phone doesn't have it. */
  get(id: string): Promise<Uint8Array | null>;
  put(id: string, bytes: Uint8Array): Promise<void>;
}

export interface EngineDeps {
  /** The network. Handed on as it is: `window.fetch` works. */
  fetch: typeof fetch;
  /** `localStorage` in the app. */
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  now: () => number;
  /** Where the server is: `''` for the app's own origin. */
  apiBase: string;
  /** The app's address without any `#…`; links are built on it. */
  appUrl: () => string;
  /**
   * The app's passes as they are right now, loaded and complete. A pass the family has that is
   * missing here is taken to have been deleted on this phone, and is deleted for everyone.
   */
  getPasses: () => Pass[];
  /** Called with the whole list when changes from other phones were merged in. `getPasses` must return it from then on. */
  setPasses: (passes: Pass[]) => void;
  /** The person's name on this phone. */
  getUser: () => string;
  /** An id for a pass that is new to this phone. */
  newId: () => string;
  /** The status or the passes changed, or a photo arrived: time to draw again. */
  onChange: () => void;
  /** The passes' photos. Without it, photos are neither sent nor fetched. */
  photos?: PhotoStore;
}

export interface FamilyStatus {
  /** `removed`: another phone removed this one from the family. Its passes are still here. */
  state: 'none' | 'active' | 'removed';
  syncing: boolean;
  /** When a sync last went through completely. */
  lastSyncAt: number | null;
  /** Changes made here that the server hasn't confirmed yet. */
  pending: number;
  /** Why the last sync failed, in a few words, or null if it didn't. */
  error: string | null;
}

export interface FamilyDevice {
  id: string;
  /** The name of the person using it, once that phone has said. */
  name: string | null;
  createdAt: number;
  lastSeenAt: number;
  via: JoinedVia;
  /** This phone. */
  current: boolean;
}

export type FamilyErrorCode =
  | 'in_family'
  | 'not_in_family'
  | 'bad_link'
  | 'invalid_invite'
  | 'not_found'
  | 'too_many_devices'
  | 'removed'
  | 'network'
  | 'rate_limited'
  | 'channel_full'
  | 'storage_full'
  | 'server'
  | 'not_saved'
  | 'failed';

/** Why a family action didn't work. `message` is written for the person using the app (no full stop). */
export class FamilyError extends Error {
  readonly code: FamilyErrorCode;

  constructor(code: FamilyErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

const MESSAGES: Record<FamilyErrorCode, string> = {
  in_family: 'This phone is already in a family',
  not_in_family: 'This phone isn’t in a family',
  bad_link: 'That isn’t a family link or code',
  invalid_invite: 'That invitation has expired or was already used',
  not_found: 'That family wasn’t found',
  too_many_devices: 'This family has as many phones as it can have',
  removed: 'This phone was removed from the family',
  network: 'Couldn’t reach the server',
  rate_limited: 'Too many tries: wait a minute',
  channel_full: 'The family’s history is full',
  storage_full: 'The family’s storage is full: delete a pass with a photo to make room',
  server: 'The server had a problem',
  not_saved: 'Couldn’t save the family’s changes on this phone',
  failed: 'Something went wrong',
};

const familyError = (code: FamilyErrorCode): FamilyError => new FamilyError(code, MESSAGES[code]);

function explain(err: unknown): FamilyError {
  if (err instanceof FamilyError) return err;
  if (!(err instanceof ApiError)) return familyError('failed');
  if (err.status === 0) return familyError('network');
  if (err.status === 401) return familyError('removed');
  const known = ['invalid_invite', 'not_found', 'too_many_devices', 'rate_limited', 'channel_full', 'storage_full'] as const;
  return familyError(known.find((code) => code === err.code) ?? 'server');
}

const PAYLOAD = /^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{22}$/;

/**
 * Find a family invitation or recovery code in scanned, pasted or typed text: a link holding
 * `#join=` or `#recover=`, or the bare `<family key>.<code>` (taken as an invitation). Null for
 * anything else, the app's `#sync=` links included.
 */
export function parseFamilyLink(text: string): { kind: 'join' | 'recover'; payload: string } | null {
  const t = text.trim();
  for (const kind of ['join', 'recover'] as const) {
    const i = t.indexOf(`#${kind}=`);
    if (i < 0) continue;
    const payload = t.slice(i + kind.length + 2);
    return PAYLOAD.test(payload) ? { kind, payload } : null;
  }
  return PAYLOAD.test(t) ? { kind: 'join', payload: t } : null;
}

// ---------- what is stored ----------

/** This phone's place in a family, and everything it knows about the family's channel. */
interface Membership {
  key: string;
  channel: string;
  deviceId: string;
  token: string;
  /** The seq of the last event applied. */
  cursor: number;
  shadow: Shadow;
  tombstones: Tombstones;
  deviceNames: DeviceNames;
  /** Encrypted events the server hasn't confirmed, oldest first. */
  outbox: OutEvent[];
  lastSyncAt: number | null;
  /** The name last sent in a `device` op; null before the first. */
  announced: string | null;
  /** IDs of photos of this phone's passes that the server is known to hold. */
  photosUp: string[];
  /**
   * Photos the server holds that no pass here uses, by ID, with when this phone first saw that.
   * They may belong to a pass another phone is still sending, so they are left alone for a day.
   */
  strays: Record<string, number>;
}

const isTime = (v: unknown): v is number => time(v, -1) >= 0;
const isStr = (v: unknown): v is string => typeof v === 'string';
const all = (v: unknown, ok: (item: unknown) => boolean): boolean => isObj(v) && Object.values(v).every(ok);
const isShadowPass = (v: unknown): boolean =>
  isObj(v) && isTime(v.editedAt) && isTime(v.createdAt) && isStr(v.addedBy) && all(v.events, (undone) => undone === 0 || undone === 1);
const isOutEvent = (v: unknown): boolean => isObj(v) && isStr(v.id) && isStr(v.data);

/** Read the stored state. Anything that isn't exactly what `persist` writes counts as no family. */
function readStored(raw: string | null): Membership | 'removed' | null {
  let v: unknown;
  try {
    v = JSON.parse(raw ?? 'null');
  } catch {
    return null;
  }
  if (!isObj(v)) return null;
  if (v.removed === true) return 'removed';
  const { key, channel, deviceId, token, cursor, shadow, tombstones, deviceNames, outbox, lastSyncAt, announced } = v;
  // Kept by versions since photos were added; a state from before has none, which is right.
  const photosUp = Array.isArray(v.photosUp) ? v.photosUp.filter(isStr) : [];
  const strays = all(v.strays, isTime) ? (v.strays as Record<string, number>) : {};
  const ok =
    isStr(key) &&
    /^[A-Za-z0-9_-]{43}$/.test(key) &&
    isStr(channel) &&
    /^[0-9a-f]{32}$/.test(channel) &&
    isStr(deviceId) &&
    /^[0-9a-f]{12}$/.test(deviceId) &&
    isStr(token) &&
    token !== '' &&
    isTime(cursor) &&
    all(shadow, isShadowPass) &&
    all(tombstones, isTime) &&
    all(deviceNames, (d) => isObj(d) && isStr(d.name) && isTime(d.at)) &&
    Array.isArray(outbox) &&
    outbox.every(isOutEvent) &&
    (lastSyncAt === null || isTime(lastSyncAt)) &&
    (announced === null || isStr(announced));
  if (!ok) return null;
  return { key, channel, deviceId, token, cursor, shadow, tombstones, deviceNames, outbox, lastSyncAt, announced, photosUp, strays } as Membership;
}

// ---------- limits ----------

/** The protocol allows 200 events and 256 KB in one upload; this stays inside both. */
const MAX_UPLOAD = 200;
const MAX_UPLOAD_CHARS = 200_000;
/** How long an invitation works, for the unlikely server that doesn't say. */
const INVITE_MS = 24 * 60 * 60_000;
/**
 * A sync goes round again while there is something new to send. That settles in a round or two;
 * the cap only keeps a fault from turning into an endless stream of requests.
 */
const MAX_ROUNDS = 8;
/** How long a photo on the server that no pass uses is left alone before this phone deletes it. */
const STRAY_MS = 24 * 60 * 60_000;

/** The events at the front of the outbox that fit in one upload. */
function firstBatch(outbox: OutEvent[]): OutEvent[] {
  const batch: OutEvent[] = [];
  let chars = 0;
  for (const e of outbox) {
    chars += e.id.length + e.data.length + 24; // with the JSON around them
    if (batch.length && (batch.length === MAX_UPLOAD || chars > MAX_UPLOAD_CHARS)) break;
    batch.push(e);
  }
  return batch;
}

/** The server understood the upload and won't take it. Trying again changes nothing; reading still works. */
const isRefusal = (err: unknown): err is ApiError => err instanceof ApiError && [400, 409, 413].includes(err.status);

const session = (m: Membership): Session => ({ channel: m.channel, token: m.token });

// ---------- the engine ----------

export class FamilyEngine {
  private readonly deps: EngineDeps;
  private readonly api: FamilyApi;
  private member: Membership | null = null;
  private removed = false;
  private keys: Promise<FamilyKeys> | null = null;
  /** The sync in progress, if any, and whether another was asked for meanwhile. */
  private running: Promise<void> | null = null;
  private again = false;
  private entering = false;
  private error: string | null = null;
  /** The end of the queue of changes to `member`: see `exclusive`. */
  private tail: Promise<unknown> = Promise.resolve();
  /** Whether the server's list of photos has been read since the app started. */
  private listed = false;

  constructor(deps: EngineDeps) {
    this.deps = deps;
    this.api = familyApi(deps.fetch, deps.apiBase);
    let raw: string | null = null;
    try {
      raw = deps.storage.getItem(FAMILY_STORAGE_KEY);
    } catch {
      // Storage is blocked: the same as having none.
    }
    const stored = readStored(raw);
    if (stored === 'removed') this.removed = true;
    else this.member = stored;
  }

  /** Where things stand. Cheap: call it whenever drawing. */
  status(): FamilyStatus {
    const m = this.member;
    return {
      state: m ? 'active' : this.removed ? 'removed' : 'none',
      syncing: this.running !== null,
      lastSyncAt: m?.lastSyncAt ?? null,
      pending: m?.outbox.length ?? 0,
      error: m ? this.error : null,
    };
  }

  /**
   * Start a family from this phone and put its passes in it. Throws FamilyError if the family
   * couldn't be made. Once it is made, trouble sending the passes shows in `status()` instead.
   */
  async create(): Promise<void> {
    await this.enter(newFamilyKey(), (channel) => this.api.createFamily(channel));
    await this.sync();
  }

  /** An invitation for one more phone: good for one use, until `expiresAt`. Show `link` as a QR code; `payload` can be typed. */
  async invite(): Promise<{ link: string; payload: string; expiresAt: number }> {
    const { key } = this.membership();
    const code = newCode();
    const codeHash = await sha256Hex(code);
    const { expiresAt } = await this.call((s) => this.api.createInvite(s, codeHash, 'invite'));
    const payload = `${key}.${code}`;
    return { link: this.link('join', payload), payload, expiresAt: expiresAt ?? this.deps.now() + INVITE_MS };
  }

  /**
   * Join the family an invitation or recovery code is for. `payload` is `<family key>.<code>`
   * (a whole link works too). The family's passes are merged into this phone's, and this phone's
   * are added to the family. Says which kind of code it was. Throws FamilyError: `in_family`,
   * `bad_link`, `invalid_invite` (used, expired or wrong), `not_found`, `too_many_devices`, `network`.
   */
  async join(payload: string): Promise<InviteKind> {
    if (this.member) throw familyError('in_family');
    const link = parseFamilyLink(payload);
    if (!link) throw familyError('bad_link');
    const [key, code] = link.payload.split('.');
    const { via } = await this.enter(key, (channel) => this.api.join(channel, code));
    // The family's passes come first, so that only what it lacks is sent.
    await this.start(true);
    return via;
  }

  /**
   * Call after saving the passes, however they changed, and after the person's name changes.
   * What changed is encrypted and put in the outbox, which is saved before anything is sent, then
   * a sync starts in the background. Never throws: trouble shows in `status()`.
   */
  localChanged(): void {
    if (!this.member) return;
    void this.queue()
      .then(() => (this.member?.outbox.length ? this.sync() : undefined))
      .catch((err: unknown) => {
        this.error = explain(err).message;
        this.deps.onChange();
      });
  }

  /**
   * Send what is waiting and fetch what other phones sent. Call it when the app opens, comes back
   * to the front or comes back online, and when the person asks. Only one sync runs at a time: a
   * call during one makes it go round again, and resolves when that is done. Never rejects: a
   * failure shows in `status().error`, and whatever wasn't sent stays in the outbox.
   */
  sync(): Promise<void> {
    return this.start(false);
  }

  /** The family's phones, oldest first. */
  async devices(): Promise<FamilyDevice[]> {
    const list = await this.call((s) => this.api.devices(s));
    const names = this.member?.deviceNames ?? {};
    return list.map((d) => ({ ...d, name: own(names, d.id)?.name || null }));
  }

  /**
   * The names of the people whose phones this phone has heard from, as far as it knows them
   * itself: no server is asked, so this works offline. Empty outside a family.
   */
  people(): string[] {
    const names = Object.values(this.member?.deviceNames ?? {}).map((d) => d.name);
    return [...new Set(names.filter((name) => name !== ''))];
  }

  /** Remove a phone from the family. It keeps its passes and stops getting changes. Removing this phone is leaving. */
  async removeDevice(id: string): Promise<void> {
    if (id === this.membership().deviceId) return this.leave();
    await this.call((s) => this.api.removeDevice(s, id));
  }

  /** Leave the family. The passes stay on this phone; changes not yet sent are dropped. Works offline too. */
  async leave(): Promise<void> {
    const m = this.member;
    if (!m) return;
    // Best effort: unreachable, the server keeps a device that nothing will ever use again.
    await this.api.removeDevice(session(m), m.deviceId).catch(() => undefined);
    await this.forget(m.token, false);
  }

  /** Acknowledge having been removed: the state goes from `removed` back to `none`. */
  dismissRemoved(): void {
    if (!this.removed) return;
    this.removed = false;
    this.persist();
    this.deps.onChange();
  }

  /** Whether the family has a recovery code, and since when. */
  recoveryStatus(): Promise<{ exists: boolean; createdAt: number | null }> {
    return this.call((s) => this.api.recovery(s));
  }

  /**
   * Make the family's recovery code, replacing any earlier one. It never expires and works any
   * number of times, so it is for keeping somewhere safe. It can't be shown again later.
   */
  async createRecovery(): Promise<{ code: string; link: string }> {
    const { key } = this.membership();
    const secret = newCode();
    const codeHash = await sha256Hex(secret);
    await this.call((s) => this.api.createInvite(s, codeHash, 'recovery'));
    const code = `${key}.${secret}`;
    return { code, link: this.link('recover', code) };
  }

  /** Make the recovery code stop working. */
  cancelRecovery(): Promise<void> {
    return this.call((s) => this.api.cancelRecovery(s));
  }

  /** How much of the family's storage is used, in bytes: its history and its photos together. */
  async storage(): Promise<Usage> {
    const { used, limit } = await this.call((s) => this.api.blobs(s));
    return { used, limit };
  }

  // ---------- joining and leaving ----------

  private membership(): Membership {
    if (!this.member) throw familyError('not_in_family');
    return this.member;
  }

  private link(kind: 'join' | 'recover', payload: string): string {
    return `${this.deps.appUrl().replace(/#.*$/, '')}#${kind}=${payload}`;
  }

  /** Register with the server as a device of the family with this key, and remember it. */
  private async enter<T extends { deviceId: string; token: string }>(key: string, register: (channel: string) => Promise<T>): Promise<T> {
    if (this.member || this.entering) throw familyError('in_family');
    this.entering = true;
    try {
      const keys = await deriveKeys(key);
      const res = await register(keys.channel);
      this.keys = Promise.resolve(keys);
      const { deviceId, token } = res;
      const nothing = { cursor: 0, shadow: {}, tombstones: {}, deviceNames: {}, outbox: [], lastSyncAt: null, announced: null, photosUp: [], strays: {} };
      this.member = { key, channel: keys.channel, deviceId, token, ...nothing };
      this.removed = false;
      this.error = null;
      this.persist();
      this.deps.onChange();
      return res;
    } catch (err) {
      // The key had the right letters, but isn't one a phone could have made.
      throw err instanceof CryptoError ? familyError('bad_link') : explain(err);
    } finally {
      this.entering = false;
    }
  }

  /** Forget the family, if this phone is still in it with this token. The passes are the app's and stay. */
  private forget(token: string, removed: boolean): Promise<void> {
    return this.exclusive(() => {
      if (this.member?.token !== token) return;
      this.member = null;
      this.keys = null;
      this.listed = false;
      this.removed = removed;
      this.error = null;
      this.persist();
      this.deps.onChange();
    });
  }

  /** One authenticated request outside a sync. A `401` means this phone was removed from the family. */
  private async call<T>(request: (s: Session) => Promise<T>): Promise<T> {
    const m = this.membership();
    try {
      return await request(session(m));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) await this.forget(m.token, true);
      throw explain(err);
    }
  }

  // ---------- state ----------

  private persist(): void {
    const { storage } = this.deps;
    try {
      if (this.member) storage.setItem(FAMILY_STORAGE_KEY, JSON.stringify({ removed: false, ...this.member }));
      else if (this.removed) storage.setItem(FAMILY_STORAGE_KEY, JSON.stringify({ removed: true }));
      else storage.removeItem(FAMILY_STORAGE_KEY);
    } catch {
      // Storage is full or blocked. Carry on from memory: the app reports its own failed saves.
    }
  }

  /**
   * Run `task` once every earlier one has finished. Every change to `member` after joining goes
   * through here, so one that has to wait in the middle (for encryption) can't have the state
   * changed under it by another. Nothing in here waits for the network.
   */
  private exclusive<T>(task: () => T | Promise<T>): Promise<T> {
    const run = this.tail.then(task);
    this.tail = run.catch(() => undefined);
    return run;
  }

  /** The membership, if it is still the one with this token. */
  private current(token: string): Membership | null {
    return this.member?.token === token ? this.member : null;
  }

  private update(token: string, change: (m: Membership) => Membership): Promise<void> {
    return this.exclusive(() => {
      const m = this.current(token);
      if (!m) return;
      this.member = change(m);
      this.persist();
      this.deps.onChange();
    });
  }

  private keysOf(m: Membership): Promise<FamilyKeys> {
    return (this.keys ??= deriveKeys(m.key));
  }

  // ---------- syncing ----------

  private start(pullFirst: boolean): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    if (!this.member) return Promise.resolve();
    const done = (async () => {
      try {
        await this.run(pullFirst);
      } finally {
        this.running = null;
      }
      this.deps.onChange();
      // Asked for in the last moments of that run, after it had decided to stop.
      if (this.again) await this.start(false);
    })();
    this.running = done;
    this.deps.onChange();
    return done;
  }

  /**
   * One sync. Each round queues what changed here, sends the outbox, then fetches. Sending comes
   * first so that a ride recorded here reaches the family even when the fetch that follows fails,
   * and so that the fetch brings this phone's own events straight back: the cursor moves past them
   * while they are still known to change nothing, instead of leaving them to be read later.
   * Fetching first would gain nothing, because merging gives the same result in either order.
   * What is fetched can leave something to send (a pass both phones had, added here first), so the
   * rounds repeat until there isn't.
   */
  private async run(pullFirst: boolean): Promise<void> {
    let token = this.member?.token;
    try {
      if (token && pullFirst) await this.pull(token);
      for (let round = 0; round < MAX_ROUNDS; round++) {
        this.again = false;
        await this.queue();
        token = this.member?.token;
        if (!token) return;
        const refused = await this.push(token);
        await this.pull(token);
        if (refused) throw refused;
        await this.queue();
        if (!this.again && !this.current(token)?.outbox.length) break;
      }
      if (token) await this.update(token, (m) => ({ ...m, lastSyncAt: this.deps.now() }));
      // The passes are in step. Their photos follow: a photo that can't be sent is no reason to hold up a ride.
      if (token) await this.photos(token);
      this.error = null;
    } catch (err) {
      // No second try straight after a failure, whoever asked for one: it would only fail again,
      // or annoy a server that just said to slow down. Everything unsent is still in the outbox.
      this.again = false;
      if (token && err instanceof ApiError && err.status === 401) await this.forget(token, true);
      else this.error = explain(err).message;
    }
  }

  /**
   * A pass put back on this phone after the family deleted it (from a backup file, say) still
   * carries its old date, and every other phone would go on treating it as deleted. Putting it
   * back was deliberate, so it is made to count as added just after the deletion.
   */
  private revived(m: Membership): Pass[] {
    const passes = this.deps.getPasses();
    const next = passes.map((p) => {
      const removedAt = own(m.tombstones, p.number);
      return removedAt !== undefined && removedAt >= p.createdAt ? { ...p, createdAt: removedAt + 1 } : p;
    });
    if (next.every((p, i) => p === passes[i])) return passes;
    this.deps.setPasses(next);
    return next;
  }

  /** Put what changed on this phone since last time in the outbox, encrypted. */
  private queue(): Promise<void> {
    return this.exclusive(async () => {
      const m = this.member;
      if (!m) return;
      const by = cleanUser(this.deps.getUser());
      const meta = { at: this.deps.now(), by, dev: m.deviceId };
      const passes = this.revived(m);
      const diff = diffOps(passes, m.shadow, meta);
      const ops: Op[] = by === m.announced ? diff.ops : [{ v: 1, t: 'device', ...meta }, ...diff.ops];
      if (!ops.length) return;
      const keys = await this.keysOf(m);
      const events = await Promise.all(ops.map(async (op) => ({ id: newEventId(), data: await encryptOp(keys, op) })));
      // This phone's own ops take effect here as they will on the others: a deletion leaves its
      // tombstone at once, so a ride another phone recorded meanwhile can't bring the pass back.
      // When the server sends them back, they change nothing.
      let state: FamilyState = { passes, shadow: diff.shadow, tombstones: m.tombstones, deviceNames: m.deviceNames };
      for (const op of ops) state = applyOp(state, op, this.deps.newId);
      // The shadow and the outbox are saved in one write: a change is either queued or still to be found.
      const { shadow, tombstones, deviceNames } = state;
      this.member = { ...m, shadow, tombstones, deviceNames, outbox: [...m.outbox, ...events], announced: by };
      this.persist();
      this.deps.onChange();
    });
  }

  /** Send the outbox. Returns the server's refusal if it won't take an upload, which then stays queued. */
  private async push(token: string): Promise<ApiError | null> {
    for (;;) {
      const m = this.current(token);
      if (!m?.outbox.length) return null;
      const batch = firstBatch(m.outbox);
      try {
        await this.api.postEvents(session(m), batch);
      } catch (err) {
        if (isRefusal(err)) return err;
        throw err;
      }
      const sent = new Set(batch.map((e) => e.id));
      await this.update(token, (now) => ({ ...now, outbox: now.outbox.filter((e) => !sent.has(e.id)) }));
    }
  }

  /** Fetch and apply every event after the cursor. */
  private async pull(token: string): Promise<void> {
    for (;;) {
      const m = this.current(token);
      if (!m) return;
      const page = await this.api.events(session(m), m.cursor);
      const keys = await this.keysOf(m);
      // An event that can't be decrypted or isn't a valid op is skipped; the cursor still moves past it.
      const ops = await Promise.all(page.events.map((e) => decryptOp(keys, e.data).then(readOp, () => null)));
      await this.exclusive(() => {
        const now = this.current(token);
        if (!now) return;
        // Applied to the passes as they are at this moment, in one go: a ride recorded while the
        // request was in the air is merged with, not overwritten.
        const passes = this.deps.getPasses();
        let state: FamilyState = { passes, shadow: now.shadow, tombstones: now.tombstones, deviceNames: now.deviceNames };
        let cursor = now.cursor;
        page.events.forEach((e, i) => {
          if (e.seq <= cursor) return;
          cursor = e.seq;
          const op = ops[i];
          if (op) state = applyOp(state, op, this.deps.newId);
        });
        // The passes are handed over before the cursor is saved. Stopped in between, the events
        // are fetched and applied again, which is harmless; the other way round they would be lost.
        if (state.passes !== passes) {
          this.deps.setPasses(state.passes);
          // If the app couldn't keep them (its storage is full), stop here. Carrying on would
          // record these passes as received, and a pass missing here would later read as deleted.
          const kept = this.deps.getPasses();
          const numbers = new Set(kept.map((p) => p.number));
          if (kept.length !== state.passes.length || state.passes.some((p) => !numbers.has(p.number))) throw familyError('not_saved');
        }
        const { shadow, tombstones, deviceNames } = state;
        this.member = { ...now, cursor, shadow, tombstones, deviceNames };
        this.persist();
        this.deps.onChange();
      });
      if (!page.more || this.current(token)?.cursor === m.cursor) return;
    }
  }

  // ---------- photos ----------

  /**
   * Bring the family's photos and this phone's in step. A pass names its photo by ID; the picture
   * is stored apart, encrypted, under that ID. So: send the photos of this phone's passes that the
   * server lacks, fetch the ones this phone lacks, and delete from the server the ones no pass
   * uses any more.
   *
   * Once each time the app starts, the server's own list is read first. That is how a photo lost
   * from the server is noticed and sent again by a phone that still has it, and how photos left
   * behind (by a phone that was lost before it could tidy up, say) are found.
   */
  private async photos(token: string): Promise<void> {
    const store = this.deps.photos;
    const first = this.current(token);
    if (!store || !first) return;
    const s = session(first);
    const keys = await this.keysOf(first);
    const wanted = new Set(this.deps.getPasses().flatMap((p) => (p.photo ? [p.photo] : [])));

    if (!this.listed && (wanted.size || first.photosUp.length || Object.keys(first.strays).length)) {
      const there = new Set((await this.api.blobs(s)).blobs.map((b) => b.id));
      const now = this.deps.now();
      await this.update(token, (m) => {
        const up = new Set(m.photosUp);
        const strays: Record<string, number> = {};
        for (const id of there) if (!wanted.has(id) && !up.has(id)) strays[id] = own(m.strays, id) ?? now;
        return { ...m, photosUp: [...there].filter((id) => up.has(id) || wanted.has(id)), strays };
      });
      this.listed = true;
    }

    // Photos no pass uses any more: at once if this phone knew them as a pass's photo, and after a
    // day if it never did, because then they may be the photo of a pass still on its way here.
    const m = this.current(token);
    if (!m) return;
    const now = this.deps.now();
    const stale = Object.entries(m.strays).flatMap(([id, since]) => (now - since >= STRAY_MS ? [id] : []));
    for (const id of [...m.photosUp, ...stale]) {
      if (wanted.has(id)) continue;
      await this.api.deleteBlob(s, id);
      await this.update(token, (x) => ({ ...x, photosUp: x.photosUp.filter((y) => y !== id), strays: without(x.strays, id) }));
    }

    const local = new Set(await store.list());
    const up = new Set(this.current(token)?.photosUp);
    let refused: ApiError | null = null;
    let arrived = false;
    for (const id of wanted) {
      if (!this.current(token)) return;
      if (local.has(id)) {
        if (up.has(id) || refused) continue;
        const bytes = await store.get(id);
        if (!bytes) continue;
        try {
          await this.api.putBlob(s, id, await encryptBlob(keys, id, bytes));
        } catch (err) {
          // Full, or too big: the same would happen to the next one. The fetching below still goes ahead.
          if (!isRefusal(err)) throw err;
          refused = err;
          continue;
        }
      } else {
        let sealed: Uint8Array;
        try {
          sealed = await this.api.getBlob(s, id);
        } catch (err) {
          // Not there yet: the phone that has it sends it after the pass, or hasn't been online since.
          if (err instanceof ApiError && err.status === 404) continue;
          throw err;
        }
        try {
          await store.put(id, await decryptBlob(keys, id, sealed));
        } catch (err) {
          if (err instanceof CryptoError) continue; // not a photo this family encrypted
          throw familyError('not_saved');
        }
        arrived = true;
      }
      await this.update(token, (x) => (x.photosUp.includes(id) ? x : { ...x, photosUp: [...x.photosUp, id], strays: without(x.strays, id) }));
    }
    if (arrived) this.deps.onChange();
    if (refused) throw refused;
  }
}

const without = <T>(record: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));
