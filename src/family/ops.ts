// Ops: what phones in a family tell each other (docs/family-protocol.md), how a phone works out
// which ops it still has to send, and what receiving one does. Pure functions: no storage, no
// network, no clock.

import {
  clampCount,
  cleanNotes,
  compareEvents,
  eventKey,
  firstAdded,
  isIsoDate,
  isPhotoId,
  mergePasses,
  minTotal,
  normalizeNumber,
  type Pass,
  type RideEvent,
} from '../passes';
import { cleanUser, isObj, time } from '../store';
import { utf8 } from './codec';

/** When, by whom and from which device an op was sent. */
export interface OpMeta {
  /** Ms since the epoch on the sending phone. */
  at: number;
  /** The sender's name. Empty if they haven't given one. */
  by: string;
  /** The sender's device ID. */
  dev: string;
}

interface OpBase extends OpMeta {
  v: 1;
}

/** A pass as phones send it: without the `id`, which each phone makes up for itself. */
export type SharedPass = Omit<Pass, 'id'>;

/** A pass's details, whole, with the events that are new or newly undone. */
export interface PassOp extends OpBase {
  t: 'pass';
  pass: SharedPass;
}

/** The pass with this number was deleted at `at`. */
export interface RemoveOp extends OpBase {
  t: 'remove';
  number: string;
}

/** The person named in `by` uses the device `dev`. */
export interface DeviceOp extends OpBase {
  t: 'device';
}

export type Op = PassOp | RemoveOp | DeviceOp;

/** What the channel is known to hold of one pass. */
export interface ShadowPass {
  editedAt: number;
  createdAt: number;
  /** Empty if unknown. */
  addedBy: string;
  /** Event key (see `eventKey`) to 1 if the channel knows the event as undone, else 0. */
  events: Record<string, 0 | 1>;
}

/** What the channel is known to hold, by pass number: everything received from it or queued for it. */
export type Shadow = Record<string, ShadowPass>;

/** When each deleted pass number was deleted (the latest time, if more than once). */
export type Tombstones = Record<string, number>;

/** Who uses each device, by device ID, and when they said so. */
export type DeviceNames = Record<string, { name: string; at: number }>;

/** Everything an op can change. */
export interface FamilyState {
  passes: Pass[];
  shadow: Shadow;
  tombstones: Tombstones;
  deviceNames: DeviceNames;
}

// ---------- reading an untrusted op ----------

// The longest texts accepted. The app's own forms stop well short of these; they are here so that
// an op always fits in an event. A person's name follows the app's rule for names (`cleanUser`),
// except in a ride event, where the name is part of the event's identity and is taken as it is.
const MAX_NUMBER = 256;
const MAX_TEXT = 120;
const MAX_EVENT_NAME = 64;
const DEVICE_ID = /^[0-9a-f]{12}$/;

const isTime = (v: unknown): v is number => time(v, -1) >= 0;
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const isName = (v: unknown): v is string => typeof v === 'string' && cleanUser(v) === v;
/** A whole number of rides the app could have recorded. */
const isCount = (v: unknown, lo = 0): v is number => typeof v === 'number' && clampCount(v, lo) === v;

function readEvent(v: unknown): RideEvent | null {
  if (!isObj(v) || !isTime(v.at) || !isText(v.by, MAX_EVENT_NAME) || !isCount(v.n)) return null;
  if ((v.type !== 'use' && v.type !== 'set') || (v.undone !== undefined && v.undone !== true)) return null;
  return { at: v.at, by: v.by, type: v.type, n: v.n, ...(v.undone ? { undone: true as const } : {}) };
}

function readSharedPass(v: unknown): SharedPass | null {
  if (!isObj(v)) return null;
  const { number, kind, name, total, expires, order, createdAt, editedAt, addedBy, notes, photo, archived } = v;
  if (!isText(number, MAX_NUMBER) || !number || normalizeNumber(number) !== number) return null;
  if (kind !== 'vehicle' && kind !== 'passenger' && kind !== 'other') return null;
  if (!isText(name, MAX_TEXT) || !name || name.trim() !== name || !isText(order, MAX_TEXT)) return null;
  if (!isCount(total, minTotal(kind)) || !isTime(createdAt) || !isTime(editedAt)) return null;
  if (expires !== null && !(typeof expires === 'string' && isIsoDate(expires))) return null;
  if (addedBy !== undefined && !isName(addedBy)) return null;
  if (notes !== undefined && !(typeof notes === 'string' && notes !== '' && cleanNotes(notes) === notes)) return null;
  if (photo !== undefined && !isPhotoId(photo)) return null;
  if (archived !== undefined && archived !== true) return null;
  if (!Array.isArray(v.events)) return null;
  const events: RideEvent[] = [];
  for (const item of v.events) {
    const event = readEvent(item);
    if (!event) return null;
    events.push(event);
  }
  if (new Set(events.map(eventKey)).size !== events.length) return null;
  events.sort(compareEvents);
  const extras = { ...(addedBy ? { addedBy } : {}), ...(notes ? { notes } : {}), ...(photo ? { photo } : {}), ...(archived ? { archived: true as const } : {}) };
  return { number, kind, name, total, expires, order, createdAt, editedAt, ...extras, events };
}

/**
 * Validate a decrypted op. Returns null for anything that isn't exactly a version 1 op of a known
 * type: such an event is skipped. Fields this version doesn't know are dropped.
 */
export function readOp(value: unknown): Op | null {
  if (!isObj(value) || value.v !== 1 || !isTime(value.at) || !isName(value.by)) return null;
  if (typeof value.dev !== 'string' || !DEVICE_ID.test(value.dev)) return null;
  const base = { v: 1 as const, at: value.at, by: value.by, dev: value.dev };
  switch (value.t) {
    case 'pass': {
      const pass = readSharedPass(value.pass);
      return pass && { ...base, t: 'pass', pass };
    }
    case 'remove': {
      const { number } = value;
      return isText(number, MAX_NUMBER) && number && normalizeNumber(number) === number ? { ...base, t: 'remove', number } : null;
    }
    case 'device':
      return { ...base, t: 'device' };
    default:
      return null;
  }
}

// ---------- records keyed by pass number ----------

// A pass number is whatever a QR code held, so it can be a name every object already has, such as
// "constructor". These read and write own properties only.

/** The value a record holds under `key`, if it holds one. */
export const own = <T>(record: Record<string, T>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined);
const put = <T>(record: Record<string, T>, key: string, value: T): Record<string, T> => ({ ...record, [key]: value });
const without = <T>(record: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));

// ---------- working out what to send ----------

/**
 * The most a pass op's events may take up, in bytes of JSON. With the longest details allowed
 * (about 4 KB, and up to 2 KB of notes) an op then stays under the 12 KB that fit in an event's
 * 16 KB of base64url.
 */
const EVENTS_BYTES = 5000;

function shared(p: Pass, events: RideEvent[]): SharedPass {
  const addedBy = cleanUser(p.addedBy);
  const { number, kind, name, total, expires, order, createdAt, editedAt, notes, photo, archived } = p;
  const extras = { ...(addedBy ? { addedBy } : {}), ...(notes ? { notes } : {}), ...(photo ? { photo } : {}), ...(archived ? { archived } : {}) };
  return { number, kind, name, total, expires, order, createdAt, editedAt, ...extras, events };
}

/** Events split into groups that each fit in one op. Always at least one group, possibly empty. */
function groups(events: RideEvent[]): RideEvent[][] {
  const out: RideEvent[][] = [[]];
  let size = 0;
  for (const e of events) {
    const bytes = utf8(JSON.stringify(e)).length + 1;
    if (size + bytes > EVENTS_BYTES && size > 0) {
      out.push([]);
      size = 0;
    }
    out[out.length - 1].push(e);
    size += bytes;
  }
  return out;
}

/** The shadow of a pass once the channel also holds `pass`: the union of the two. */
function withPass(known: ShadowPass | undefined, pass: SharedPass): ShadowPass {
  const events = { ...known?.events };
  for (const e of pass.events) events[eventKey(e)] = e.undone || events[eventKey(e)] ? 1 : 0;
  return { editedAt: Math.max(known?.editedAt ?? 0, pass.editedAt), ...firstAdded(known ?? pass, pass), events };
}

/**
 * The ops that bring the channel up to date with this phone's passes, and the shadow as it will be
 * once they are delivered. Queue the ops and keep that shadow together, and no change is ever sent
 * twice.
 *
 * A pass the shadow doesn't have is sent whole. One it has is sent again only if its details were
 * edited since, it was first added earlier than the channel knows, or it has events the channel
 * lacks or doesn't know to be undone: then with its details and just those events. A pass in the
 * shadow that this phone no longer has was deleted here, at `meta.at`. A pass that could not be
 * read back by `readOp` (a number or name far longer than any real one) is not shared.
 * A long history goes out as several ops, each small enough for one event.
 *
 * So `passes` has to be the phone's whole list: leaving a pass out deletes it for the family.
 */
export function diffOps(passes: Pass[], shadow: Shadow, meta: OpMeta): { ops: Op[]; shadow: Shadow } {
  const base = { v: 1 as const, at: meta.at, by: meta.by, dev: meta.dev };
  const ops: Op[] = [];
  const next: [string, ShadowPass][] = [];
  const here = new Set<string>();
  for (const p of passes) {
    if (here.has(p.number)) continue;
    here.add(p.number);
    const known = own(shadow, p.number);
    const details = readSharedPass(shared(p, []));
    if (!details) {
      if (known) next.push([p.number, known]);
      continue;
    }
    const events = p.events.filter((e) => {
      const had = known?.events[eventKey(e)];
      return readEvent(e) && (had === undefined || (e.undone && had === 0));
    });
    const after = withPass(known, { ...details, events });
    const sameOrigin = after.createdAt === known?.createdAt && after.addedBy === known.addedBy;
    if (known && sameOrigin && after.editedAt === known.editedAt && !events.length) {
      next.push([p.number, known]);
      continue;
    }
    for (const group of groups(events)) ops.push({ ...base, t: 'pass', pass: { ...details, events: group } });
    next.push([p.number, after]);
  }
  for (const [number, known] of Object.entries(shadow)) {
    // On a phone whose clock is behind, "now" can be before the pass was added, and a deletion
    // dated then would delete nothing. It is dated no earlier than the pass.
    if (!here.has(number)) ops.push({ ...base, at: Math.max(meta.at, known.createdAt), t: 'remove', number });
  }
  return { ops, shadow: Object.fromEntries(next) };
}

// ---------- receiving ----------

/**
 * What `state` becomes when `op` arrives. Applying an op twice, or one this phone sent itself,
 * changes nothing, and ops for different passes can arrive in any order. `newId` names a pass this
 * phone didn't have. Parts of the state that an op doesn't change are returned as they were, so
 * `next.passes !== state.passes` tells whether the passes changed.
 */
export function applyOp(state: FamilyState, op: Op, newId: () => string): FamilyState {
  switch (op.t) {
    case 'pass': {
      const { number, createdAt } = op.pass;
      const removedAt = own(state.tombstones, number);
      // Deleted after this copy was added: the pass stays deleted.
      if (removedAt !== undefined && removedAt >= createdAt) return state;
      const mine = state.passes.find((p) => p.number === number);
      const merged = mergePasses(state.passes, [{ ...op.pass, id: mine ? mine.id : newId() }]);
      const changed = merged.added.length + merged.updated.length > 0;
      const shadow = put(state.shadow, number, withPass(own(state.shadow, number), op.pass));
      return { ...state, passes: changed ? merged.passes : state.passes, shadow };
    }
    case 'remove': {
      const { number } = op;
      const at = Math.max(op.at, own(state.tombstones, number) ?? 0);
      const known = own(state.shadow, number);
      // A pass added again after the deletion is a new pass, here and in the channel.
      const gone = (p: Pass) => p.number === number && p.createdAt <= at;
      return {
        ...state,
        passes: state.passes.some(gone) ? state.passes.filter((p) => !gone(p)) : state.passes,
        shadow: known && known.createdAt <= at ? without(state.shadow, number) : state.shadow,
        tombstones: put(state.tombstones, number, at),
      };
    }
    case 'device': {
      const known = own(state.deviceNames, op.dev);
      if (known && known.at > op.at) return state;
      return { ...state, deviceNames: put(state.deviceNames, op.dev, { name: op.by, at: op.at }) };
    }
  }
}
