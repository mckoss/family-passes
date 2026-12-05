// Storage for family sync, on SQLite. Everything here is opaque to the server: channel and device
// IDs, hashes of tokens and codes, encrypted events and encrypted photos ("blobs"). See
// docs/family-protocol.md.
//
// node:sqlite is synchronous, so each method runs to completion before another request is looked
// at; transactions are there so that a crash cannot leave half of a change behind.

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type InviteKind = 'invite' | 'recovery';
export type Via = 'create' | InviteKind;

export interface Device {
  id: string;
  createdAt: number;
  lastSeenAt: number;
  via: Via;
}

export interface NewDevice {
  id: string;
  tokenHash: string;
}

export interface NewEvent {
  id: string;
  data: string;
}

export interface StoredEvent extends NewEvent {
  seq: number;
}

export interface BlobInfo {
  id: string;
  /** In bytes. */
  size: number;
}

export type JoinResult = InviteKind | 'invalid_invite' | 'too_many_devices';
/** Why something was not stored: the channel has too many events, or too many bytes or blobs. */
export type Full = 'channel_full' | 'storage_full';

/** One entry per schema version; a database is brought forward by running the ones it lacks. */
const MIGRATIONS = [
  `CREATE TABLE channels (
     id TEXT PRIMARY KEY,
     created_at INTEGER NOT NULL,
     last_activity_at INTEGER NOT NULL
   ) STRICT;
   CREATE TABLE devices (
     id TEXT NOT NULL,
     channel TEXT NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
     token_hash TEXT NOT NULL UNIQUE,
     via TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     last_seen_at INTEGER NOT NULL,
     PRIMARY KEY (channel, id)
   ) STRICT;
   CREATE TABLE invites (
     channel TEXT NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
     code_hash TEXT NOT NULL,
     kind TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     expires_at INTEGER,
     used_at INTEGER,
     PRIMARY KEY (channel, code_hash)
   ) STRICT;
   CREATE TABLE events (
     channel TEXT NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
     seq INTEGER NOT NULL,
     id TEXT NOT NULL,
     data TEXT NOT NULL,
     received_at INTEGER NOT NULL,
     PRIMARY KEY (channel, seq),
     UNIQUE (channel, id)
   ) STRICT, WITHOUT ROWID;
   CREATE INDEX channels_activity ON channels (last_activity_at);`,

  // `seq` runs across all channels and gives the order in which blobs were stored. Unlike events
  // this is an ordinary rowid table, which is what SQLite advises for rows this large; `data` is
  // last so that the other columns can be read without it.
  `CREATE TABLE blobs (
     seq INTEGER PRIMARY KEY,
     channel TEXT NOT NULL REFERENCES channels (id) ON DELETE CASCADE,
     id TEXT NOT NULL,
     received_at INTEGER NOT NULL,
     data BLOB NOT NULL,
     UNIQUE (channel, id)
   ) STRICT;`,
];

/** Thrown inside a transaction to undo it; the method that threw it returns `reason` instead. */
class Refused extends Error {
  readonly reason: Full;

  constructor(reason: Full) {
    super(reason);
    this.reason = reason;
  }
}

export type Store = ReturnType<typeof openStore>;

/** Opens (and if need be creates or upgrades) the database at `path`; `:memory:` keeps it in memory. */
export function openStore(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

  function tx<T>(fn: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  const { user_version: found } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  // Happens when a deploy is rolled back past a schema change. Guessing would risk the data.
  if (found > MIGRATIONS.length) {
    db.close();
    throw new Error(`The database at ${path} has schema version ${found}; this server knows only ${MIGRATIONS.length}.`);
  }
  for (let v = found; v < MIGRATIONS.length; v++) {
    tx(() => db.exec(`${MIGRATIONS[v]}; PRAGMA user_version = ${v + 1};`));
  }

  const q = {
    channel: db.prepare('SELECT 1 FROM channels WHERE id = ?'),
    addChannel: db.prepare('INSERT INTO channels (id, created_at, last_activity_at) VALUES (?, ?, ?)'),
    active: db.prepare('UPDATE channels SET last_activity_at = ? WHERE id = ?'),
    sweepChannels: db.prepare('DELETE FROM channels WHERE last_activity_at < ?'),

    addDevice: db.prepare(
      'INSERT INTO devices (channel, id, token_hash, via, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)',
    ),
    deviceByToken: db.prepare('SELECT id FROM devices WHERE token_hash = ? AND channel = ?'),
    devices: db.prepare(
      `SELECT id, created_at AS createdAt, last_seen_at AS lastSeenAt, via
       FROM devices WHERE channel = ? ORDER BY created_at, id`,
    ),
    deviceCount: db.prepare('SELECT COUNT(*) AS n FROM devices WHERE channel = ?'),
    seen: db.prepare('UPDATE devices SET last_seen_at = ? WHERE channel = ? AND id = ?'),
    deleteDevice: db.prepare('DELETE FROM devices WHERE channel = ? AND id = ?'),

    invite: db.prepare('SELECT kind, expires_at AS expiresAt, used_at AS usedAt FROM invites WHERE channel = ? AND code_hash = ?'),
    addInvite: db.prepare(
      'INSERT INTO invites (channel, code_hash, kind, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    ),
    useInvite: db.prepare('UPDATE invites SET used_at = ? WHERE channel = ? AND code_hash = ?'),
    deleteInvite: db.prepare('DELETE FROM invites WHERE channel = ? AND code_hash = ?'),
    deleteExpired: db.prepare("DELETE FROM invites WHERE channel = ? AND kind = 'invite' AND expires_at <= ?"),
    // Keeps the newest ? outstanding invites of the channel.
    deleteOldest: db.prepare(
      `DELETE FROM invites WHERE rowid IN (
         SELECT rowid FROM invites WHERE channel = ? AND kind = 'invite' AND used_at IS NULL
         ORDER BY created_at DESC, rowid DESC LIMIT -1 OFFSET ?)`,
    ),
    sweepInvites: db.prepare("DELETE FROM invites WHERE kind = 'invite' AND expires_at <= ?"),
    recovery: db.prepare("SELECT created_at AS createdAt FROM invites WHERE channel = ? AND kind = 'recovery'"),
    deleteRecovery: db.prepare("DELETE FROM invites WHERE channel = ? AND kind = 'recovery'"),

    lastSeq: db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM events WHERE channel = ?'),
    addEvent: db.prepare(
      `INSERT INTO events (channel, seq, id, data, received_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (channel, id) DO NOTHING`,
    ),
    events: db.prepare('SELECT seq, id, data FROM events WHERE channel = ? AND seq > ? ORDER BY seq LIMIT ?'),

    // octet_length takes a value's size from its row header, so neither sum reads a blob's bytes.
    usage: db.prepare(
      `SELECT (SELECT COALESCE(SUM(octet_length(data)), 0) FROM events WHERE channel = ?1)
            + (SELECT COALESCE(SUM(octet_length(data)), 0) FROM blobs WHERE channel = ?1) AS bytes`,
    ),
    blobSize: db.prepare('SELECT octet_length(data) AS size FROM blobs WHERE channel = ? AND id = ?'),
    blobCount: db.prepare('SELECT COUNT(*) AS n FROM blobs WHERE channel = ?'),
    addBlob: db.prepare('INSERT INTO blobs (channel, id, received_at, data) VALUES (?, ?, ?, ?)'),
    blob: db.prepare('SELECT data FROM blobs WHERE channel = ? AND id = ?'),
    blobs: db.prepare('SELECT id, octet_length(data) AS size FROM blobs WHERE channel = ? ORDER BY seq'),
    deleteBlob: db.prepare('DELETE FROM blobs WHERE channel = ? AND id = ?'),
  };

  /**
   * The bytes a channel holds: the `data` of all its events plus all its blobs. Always counted from
   * the rows themselves, so there is no total to keep in step, and channels from before blobs
   * existed need nothing done to them. A channel at its limits takes a few milliseconds.
   */
  function usage(channel: string): number {
    return (q.usage.get(channel) as { bytes: number }).bytes;
  }

  return {
    hasChannel(channel: string): boolean {
      return q.channel.get(channel) !== undefined;
    },

    /** Makes the channel and its first device. False when the channel already exists. */
    createChannel(channel: string, device: NewDevice, now: number): boolean {
      return tx(() => {
        if (q.channel.get(channel)) return false;
        q.addChannel.run(channel, now, now);
        q.addDevice.run(channel, device.id, device.tokenHash, 'create', now, now);
        return true;
      });
    },

    /** The ID of the channel's device that holds the token with this hash, if there is one. */
    deviceForToken(channel: string, tokenHash: string): string | undefined {
      return (q.deviceByToken.get(tokenHash, channel) as { id: string } | undefined)?.id;
    },

    devices(channel: string): Device[] {
      return q.devices.all(channel) as unknown as Device[];
    },

    deleteDevice(channel: string, id: string): boolean {
      return q.deleteDevice.run(channel, id).changes === 1;
    },

    /** Records that a device read or wrote events or blobs, which also counts as activity in the channel. */
    touch(channel: string, deviceId: string, now: number): void {
      tx(() => {
        q.seen.run(now, channel, deviceId);
        q.active.run(now, channel);
      });
    },

    /**
     * Stores the hash of an invite or recovery code. A recovery code replaces the channel's previous
     * one; an invite pushes out the oldest outstanding ones beyond `maxOutstanding`.
     */
    putInvite(channel: string, codeHash: string, kind: InviteKind, now: number, expiresAt: number | null, maxOutstanding: number): void {
      tx(() => {
        q.deleteInvite.run(channel, codeHash);
        if (kind === 'recovery') {
          q.deleteRecovery.run(channel);
        } else {
          q.deleteExpired.run(channel, now);
          q.deleteOldest.run(channel, maxOutstanding - 1);
        }
        q.addInvite.run(channel, codeHash, kind, now, expiresAt);
      });
    },

    recoveryCreatedAt(channel: string): number | null {
      return (q.recovery.get(channel) as { createdAt: number } | undefined)?.createdAt ?? null;
    },

    deleteRecovery(channel: string): void {
      q.deleteRecovery.run(channel);
    },

    /** Adds a device to the channel if the code is good, and says which kind of code it was. */
    join(channel: string, codeHash: string, device: NewDevice, now: number, maxDevices: number): JoinResult {
      return tx(() => {
        const invite = q.invite.get(channel, codeHash) as
          | { kind: InviteKind; expiresAt: number | null; usedAt: number | null }
          | undefined;
        if (!invite) return 'invalid_invite';
        if (invite.kind === 'invite' && (invite.usedAt !== null || invite.expiresAt === null || invite.expiresAt <= now)) {
          return 'invalid_invite';
        }
        // Checked before the invite is spent, so that it can be used once there is room.
        if ((q.deviceCount.get(channel) as { n: number }).n >= maxDevices) return 'too_many_devices';
        if (invite.kind === 'invite') q.useInvite.run(now, channel, codeHash);
        q.addDevice.run(channel, device.id, device.tokenHash, invite.kind, now, now);
        q.active.run(now, channel);
        return invite.kind;
      });
    },

    /**
     * Appends the events the channel does not have yet (by `id`), numbering them from the channel's
     * latest `seq`. Returns that latest `seq` afterwards. When the channel would then hold more than
     * `cap` events or more than `maxBytes` bytes, stores nothing and says which.
     */
    addEvents(channel: string, events: NewEvent[], now: number, cap: number, maxBytes: number): number | Full {
      try {
        return tx(() => {
          let { seq } = q.lastSeq.get(channel) as { seq: number };
          let added = 0;
          for (const e of events) {
            if (q.addEvent.run(channel, seq + 1, e.id, e.data, now).changes === 1) {
              seq++;
              added++;
            }
          }
          if (events.length > 0 && seq > cap) throw new Refused('channel_full');
          // Only when something was added, so that a retry of stored events is fine in a full channel.
          if (added > 0 && usage(channel) > maxBytes) throw new Refused('storage_full');
          return seq;
        });
      } catch (err) {
        if (err instanceof Refused) return err.reason;
        throw err;
      }
    },

    eventsAfter(channel: string, after: number, limit: number): StoredEvent[] {
      return q.events.all(channel, after, limit) as unknown as StoredEvent[];
    },

    /** The bytes the channel's events and blobs take up, which is what its storage limit counts. */
    usage,

    /**
     * Stores a blob unless the channel has one with this `id`, which is then left as it is. Returns
     * the size of the stored blob and whether this call stored it, or null, having stored nothing,
     * when the channel would then hold more than `maxBlobs` blobs or more than `maxBytes` bytes.
     */
    putBlob(
      channel: string,
      id: string,
      data: Uint8Array,
      now: number,
      maxBlobs: number,
      maxBytes: number,
    ): { size: number; created: boolean } | null {
      return tx(() => {
        const stored = q.blobSize.get(channel, id) as { size: number } | undefined;
        if (stored) return { size: stored.size, created: false };
        if ((q.blobCount.get(channel) as { n: number }).n >= maxBlobs) return null;
        if (usage(channel) + data.length > maxBytes) return null;
        q.addBlob.run(channel, id, now, data);
        return { size: data.length, created: true };
      });
    },

    blob(channel: string, id: string): Uint8Array | undefined {
      return (q.blob.get(channel, id) as { data: Uint8Array } | undefined)?.data;
    },

    /** The channel's blobs, oldest first. */
    blobs(channel: string): BlobInfo[] {
      return q.blobs.all(channel) as unknown as BlobInfo[];
    },

    deleteBlob(channel: string, id: string): void {
      q.deleteBlob.run(channel, id);
    },

    /**
     * Deletes channels with no activity since `inactiveSince`, with all they hold, and invites that
     * expired before `now`. Returns the number of channels deleted.
     */
    sweep(inactiveSince: number, now: number): number {
      return tx(() => {
        q.sweepInvites.run(now);
        return Number(q.sweepChannels.run(inactiveSince).changes);
      });
    },

    close(): void {
      db.close();
    },
  };
}
