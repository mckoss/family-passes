# Family sync protocol

How phones in a family keep their passes in step through the server. The server stores only encrypted blobs; everything about passes is encrypted and decrypted on the phones.

This is the contract between `server/` and `src/family/`. Change both together.

## Keys and identifiers

| Thing | Made by | Form | Who knows it |
| --- | --- | --- | --- |
| Family key | First phone | 32 random bytes, written as base64url (43 characters) | Phones in the family only |
| Channel ID | Derived | HKDF-SHA-256(family key, salt empty, info `family-passes/v1/channel`), 16 bytes, lowercase hex (32 characters) | Phones and server |
| Content key | Derived | HKDF-SHA-256(family key, salt empty, info `family-passes/v1/content`), 32 bytes, AES-256-GCM | Phones only |
| Device ID | Server | 12 lowercase hex characters | Phones and server |
| Device token | Server | 32 random bytes as base64url; the server keeps only its SHA-256 | That phone |
| Invite code | Inviting phone | 16 random bytes as base64url (22 characters); the server keeps only its SHA-256 | Inviting and invited phone |
| Recovery code | A phone | Same form as an invite code | Whoever saved it |

"SHA-256 of a code or token" always means the lowercase hex SHA-256 of the UTF-8 bytes of its base64url text.

### Links

- Invite: `<app address>#join=<family key>.<invite code>`
- Recovery: `<app address>#recover=<family key>.<recovery code>`

The app address is where the app is served, `https://family-passes.mckoss.com/app/`. The landing page at `/` passes a `#join=`, `#recover=` or `#sync=` link on to the app, so a link without `app/` still works.

The part after `#` is never sent to a server. The same `<family key>.<code>` text is what a QR code carries (as the full link) and what a person can type or paste.

## Encrypted events

An event's `data` is base64url of:

```
0x01 | 12-byte random IV | AES-256-GCM ciphertext and tag
```

- Plaintext: the UTF-8 JSON of one **op** (below).
- Additional authenticated data: the UTF-8 bytes of the channel ID.
- An event also has an `id`: 16 random bytes as base64url (22 characters), made by the phone. It is sent in the clear and exists only so that a retried upload is not stored twice.

## Ops

Every op has `v: 1`, `t` (its type), `at` (milliseconds since 1970 on the sending phone), `by` (the person's name) and `dev` (the sender's device ID).

### `pass`

```json
{ "v": 1, "t": "pass", "at": 1780000000000, "by": "Mike", "dev": "0123456789ab",
  "pass": { "number": "…", "kind": "vehicle", "name": "Car", "total": 20, "expires": "2027-02-20", "order": "",
            "createdAt": 1780000000000, "editedAt": 1780000000000, "addedBy": "Mike",
            "events": [ { "at": 1780000000000, "by": "Mike", "type": "use", "n": 1 } ] } }
```

- `pass` is a `Pass` from `src/passes.ts` without its local `id`. `events` may hold only the events that are new or changed since the sender last synced; details are always sent whole.
- Applying it merges it into the local passes with `mergePasses`: events are united (an event undone on either side stays undone), details come from the copy with the later `editedAt`, `createdAt` becomes the earlier of the two, and `addedBy` comes from the copy with the earlier `createdAt`.
- It is ignored when a tombstone exists for the number with `at >= pass.createdAt` (see `remove`).

### `remove`

```json
{ "v": 1, "t": "remove", "at": 1780000000000, "by": "Mike", "dev": "0123456789ab", "number": "…" }
```

- Records a tombstone for the number (keeping the latest `at`) and deletes the local pass with that number if its `createdAt <= at`.
- A pass added again later has a newer `createdAt`, so it is not affected.

### `device`

```json
{ "v": 1, "t": "device", "at": 1780000000000, "by": "Debbie", "dev": "0123456789ab" }
```

- Says which person uses the device with that ID. Sent when a phone joins or creates a family and when its person's name changes. The latest one per `dev` wins.

Unknown op types and ops that fail to decrypt or validate are skipped, not fatal.

## Server API

Base path `/api`. Requests and responses are JSON (`content-type: application/json`). Times are milliseconds since 1970.

Errors: `{ "error": { "code": "<code>", "message": "<text>" } }` with the HTTP status shown below.

Authenticated calls send `Authorization: Bearer <device token>`. The token must belong to a device of the channel in the path; otherwise `401 unauthorized`. A phone that gets `401` on a channel it was using has been removed from the family.

| Call | Auth | Request | Success | Errors |
| --- | --- | --- | --- | --- |
| `GET /api/health` | no | | `200 { "ok": true, "version": "<semver>" }` | |
| `POST /api/families` | no | `{ "channel": "<channel id>" }` | `201 { "deviceId", "token" }` | `409 exists`, `400 bad_request` |
| `POST /api/families/:channel/invites` | yes | `{ "codeHash": "<sha-256>", "kind": "invite" \| "recovery" }` | `201 { "expiresAt": <time or null> }` | `400 bad_request` |
| `POST /api/families/:channel/join` | no | `{ "code": "<invite or recovery code>" }` | `201 { "deviceId", "token", "via": "invite" \| "recovery" }` | `403 invalid_invite`, `409 too_many_devices`, `404 not_found` |
| `GET /api/families/:channel/recovery` | yes | | `200 { "exists": <bool>, "createdAt": <time or null> }` | |
| `DELETE /api/families/:channel/recovery` | yes | | `204` | |
| `GET /api/families/:channel/events?after=<seq>` | yes | | `200 { "events": [ { "seq", "id", "data" } ], "more": <bool> }` | `400 bad_request` |
| `POST /api/families/:channel/events` | yes | `{ "events": [ { "id", "data" } ] }` | `200 { "seq": <latest seq in channel> }` | `400 bad_request`, `413 too_large`, `409 channel_full` |
| `GET /api/families/:channel/devices` | yes | | `200 { "devices": [ { "id", "createdAt", "lastSeenAt", "via", "current" } ] }` | |
| `DELETE /api/families/:channel/devices/:id` | yes | | `204` | `404 not_found` |

Any call can also answer `429 rate_limited` with a `Retry-After` header (seconds), `404 not_found` for an unknown channel or route, and `400 bad_request` for a malformed body.

Details:

- **Creating a family** makes the channel and its first device (`via: "create"`).
- **Invites** (`kind: "invite"`) work once and expire 15 minutes after they are made. A channel can have several outstanding.
- **The recovery code** (`kind: "recovery"`) never expires and can be used any number of times. A channel has at most one; making a new one replaces the old one. `DELETE …/recovery` cancels it.
- **Joining** with a valid code makes a new device. An invite is marked used; a recovery code is not.
- **Events** are numbered per channel from 1 in the order the server stored them. `after` defaults to 0. A response holds at most 500 events; `more` says whether to ask again. Uploading an event whose `id` the channel already has is ignored (that is how a retry is made safe). Reading or writing events updates the device's `lastSeenAt`.
- **Devices**: `via` is `create`, `invite` or `recovery`; `current` marks the caller. Any device of the channel can delete any device, including itself (leaving). A channel with no devices is kept, so the recovery code still works.

### Limits

| Limit | Value |
| --- | --- |
| Request body | 256 KB |
| `data` of one event | 16 KB (base64url text) |
| Events in one upload | 200 |
| Events in a channel | 20,000 (`409 channel_full`) |
| Devices in a channel | 20 (`409 too_many_devices`) |
| Outstanding invites in a channel | 20 (oldest dropped) |
| Rate, per client address | 120 requests a minute; creating families and joining: 10 a minute |
| Retention | A channel with no event or device activity for 18 months is deleted |

## What the server can and can't see

It sees channel IDs, device IDs, hashes of tokens and codes, the size and time of each event, and network addresses. It cannot see pass numbers, names, ride counts, or which pass an event concerns, and it cannot tell which person a device belongs to.
