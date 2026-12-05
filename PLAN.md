# Plan and backlog

## Decided

### Fetching the rides left from WSF: not possible

Investigated for 0.2.0. The count can't be read from WSF by this app, with or without a proxy:

- **From the page itself.** The store (`wave2go.wsdot.com`) sends no cross-origin permission headers, so a browser won't let a page on another site read its responses.
- **Through a proxy.** The store is behind a Cloudflare managed challenge ("Just a moment…", HTTP 403 with `cf-mitigated: challenge`). A server-side fetch gets the challenge, not the page. Getting past it would mean defeating WSF's bot protection, which this project won't do.
- **Public API.** WSDOT's ferries API (`wsdot.wa.gov/ferries/api/`) covers fares, schedules, terminals and vessels. It has nothing about passes.

So the count comes from what the phones record, kept in step by syncing phone to phone, and "Check on WSF" plus "Correct count" covers the occasional check against the real balance. Revisit only if WSF publishes an API for pass balances.

## Proposed: online family sync

**Status:** designed, not built. The open decisions are listed at the end.

### Goal

A family shares its passes across several phones and each phone stays up to date by itself:

- A ride recorded on one phone shows up on the others.
- A pass added on one phone appears on the others, with its QR code, as passes are bought and used up.
- The history shows who did what and when, including who added (bought) each pass.
- Nobody logs in. There are no accounts, emails or passwords.
- The server never sees a pass number, a name or a ride count.
- A family can see which phones are linked and remove one.

Everything still works offline. A phone records rides locally and catches up when it is next online.

### How it works

#### One family channel

- The first phone creates a **family** by generating a random family key (at least 128 bits). The key never leaves the phones that belong to the family.
- Two values are derived from the key with different labels:
  - a **channel ID**, which the server sees and uses to file the family's events;
  - an **encryption key**, which the server never sees.
- Everything the family shares is an **event**, encrypted on the phone before upload. The server stores an append-only log of encrypted blobs per channel and nothing else about their content.
- A phone belongs to one family at a time.

Because the family key is random, nothing depends on pass numbers being hard to guess, and no slow key derivation is needed.

#### Events

The app already keeps each pass as a list of events and merges two phones' lists by combining them. The channel extends that:

| Event | Contents | Shown in the history as |
| --- | --- | --- |
| Pass added | Number, kind, name, rides, expiration, order number, who added it | "Mike added this pass", with the purchase date when known |
| Pass edited | The changed details | Not shown; the newest edit wins |
| Rides used | Count | "Debbie used 1 ride" |
| Count corrected | New count | "Mike set the count to 15 (was 18)" |
| Undo | Which event it cancels | The cancelled entry, struck through |
| Pass removed | Which pass | The pass leaves every phone's list |
| Device record | Device ID, person's name, last sync time | The list of linked phones |

Each event carries the time, the person's name and the device ID of the phone that made it.

Changes this needs in the current model:

- **Event IDs.** Events are identified today by time plus name. They get a random ID made on the phone, so two phones with the same name can't collide.
- **Undo as an event.** Undo is a flag on the event today. In an append-only log it becomes its own event that names the one it cancels.
- **Pass added and pass removed** are new. "Pass removed" also fixes the backlog item where a deleted pass comes back from another phone.
- **Device ID.** Each phone generates a random ID on first use.

#### Purchase history

- Adding a pass is the first event in its history, so it reaches every phone like any other event.
- The app treats whoever adds the pass as the buyer. A "bought by" choice in the add form would cover the case where one person buys and another adds.
- **Purchase date.** The app only sees the moment a pass is added. The order number starts with the purchase date (`20261023-…`), and on both passes examined (a vehicle pass and a passenger pass bought six weeks apart) that date plus 120 days equals the expiration date. When an order number is present the entry can read "Purchased Oct 23, added by Mike on Dec 3".

#### Linking a phone

1. A linked phone chooses "Invite a phone". It registers a one-time invite code with the server (the server keeps only a hash) that expires after a few minutes.
2. It shows a QR code, or sends a link, carrying the family key and the invite code. The key travels in the part of the link after `#`, which browsers do not send to servers.
3. The new phone presents the invite code. The server marks it used and issues that device its own **access token**.
4. The new phone pulls the channel, decrypts it and shows the family's passes. The app offers to add any passes already on that phone to the family.

An invite can't be used twice, so an old link in a message thread is harmless once used or expired.

#### Syncing

- **When:** on opening the app, after recording anything, when the phone comes back online, and when the app returns to the foreground.
- **Push:** upload events this phone hasn't sent yet.
- **Pull:** fetch events after the last one seen. The server numbers events only so a phone can ask for "everything after N"; the order that matters for counting is still each event's own time.
- **Merge:** as today. Events are combined, a correction replaces what came before it in time, an undo cancels its target.
- The app shows when it last synced.

#### Seeing and removing linked phones

- Every request carries the device's access token, so the server knows exactly how many devices can reach a channel, without knowing whose they are.
- Each phone posts an encrypted device record. The app lists them: "Mike's phone (this one)", "Debbie's phone, synced 2 hours ago". A device that has access but has posted no record is listed as unidentified.
- **Leaving:** a phone deletes its own token on the server and its copy of the family key. It asks whether to keep the passes on that phone.
- **Removing another phone:** any member tells the server to delete that device's token. The server then refuses it. It can't rejoin without a new invite, and no other phone has to rescan anything. The removed phone sees "This phone was removed from the family" and keeps what it already had.

#### Getting back in

- **Lost phone, reinstall, or cleared browser data:** another member shows an invite and the phone scans it. Passes and history come back from the server. Only rides the old phone hadn't uploaded are lost. The old entry is then removed from the device list. The person types their name again; earlier entries stay under that name.
- **Nobody left to invite:** with no login there is no way back in, because the only copies of the key are gone. An optional **recovery code** covers this. It is offered when the family is created, works like an invite that doesn't expire, shows up as a new device when used, and can be cancelled and reissued by any member. Without one, the family starts over: passes are re-added from the WSF emails or wallet, and the ride history is lost.

#### Bringing in passes from the current app

The family version will live at a new address (a subdomain of mckoss.com), which a browser treats as a separate site with separate storage. Passes saved at the current address do not follow by themselves. The way across is the backup file:

1. In the current app: Settings → save a backup. The file holds every pass with its full history (format 1).
2. In the family version: restore that file. Each pass in it is added to the family, with its history, and reaches the other phones like any other pass.

What this requires:

- **The family version keeps reading format 1 files**, converting them to the new event model on the way in.
- **Converted events get the same ID on every phone.** The ID of an old event is worked out from what identifies it today (its time and name), not made at random. Otherwise two people restoring the same backup would each add a copy of every ride and the count would come out wrong.
- **Old passes have no "added by".** They record when they were created but not by whom, so their history starts with "Added Dec 3" and no name.
- **Restoring twice, or restoring a pass the family already has, changes nothing.** Passes match on their number and events on their ID, as merging works today.

### The server

Small enough to be one file. It needs:

- **Tables:** events (channel, sequence number, blob, time received), devices (channel, token hash, time added), invites (channel, code hash, expiry, used; the recovery code is an invite with no expiry).
- **Operations:** create a channel, create an invite, redeem an invite, push events, pull events after a sequence number, list devices, delete a device.
- **Limits:** a size cap per event, a cap on events and devices per channel, rate limits per address, and requests accepted only from the app's own origin.
- **Retention:** a channel untouched for about 18 months is deleted. Passes expire well inside that.

What the server can see: channel IDs, how many devices each has, the size and timing of events, and network addresses. It cannot see pass numbers, names, counts or which pass an event is about.

### Limits to be clear about

- **A removed phone can still ride.** It keeps the numbers of passes it already received, and the number is all a terminal needs. Only WSF can cancel a pass. Removal stops new passes and later ride updates from reaching it.
- **Removal relies on the server.** The removed phone still holds the family key; the server refusing its token is what cuts it off. Someone with both a removed phone and a copy of the server's data could read later events. Re-keying the family on every removal would close that, at the cost of much more machinery, and is not planned.
- **Anyone in the family can add events and remove devices.** There are no roles. This matches the trust that already exists: everyone holding a pass number can spend it.
- **Clocks.** Events are ordered by the time on the phone that made them, as now. A phone with a badly wrong clock can put a correction in the wrong place.
- **The "no server" promise changes.** The README says passes are stored only on the device. With sync on, encrypted copies are on a server. The wording has to change, and sync should be something a person turns on, not a default.
- **Linking needs a connection** on both phones. The existing phone-to-phone code keeps working offline and copies passes without linking.

### Considered and set aside

- **Hashing the pass number as the shared secret.** Zero setup: anyone who types the same number lands in the same channel. Set aside because a phone can't find a channel for a pass it hasn't been given yet, so new passes couldn't spread, and because access to a number can't be withdrawn, so there is no unlinking. Pass numbers are believed to be random and sparse, which would have made the hash itself safe.
- **Accounts or passkeys.** They would solve recovery, but the aim is no login at all.
- **Re-keying on removal.** See the limits above.

### Build order

Each step can ship by itself.

1. **Model changes, no server.** Event IDs, device ID, undo as an event, "pass added" with who and when, and the purchase date from the order number. These travel through the existing phone-to-phone sync too.
2. **Server.** The log, device tokens and invites, with tests.
3. **Family in the app.** Create a family, invite and join, automatic sync, the "last synced" indicator, and the privacy wording.
4. **Linked phones.** The device list, leaving and removing.
5. **Recovery code.**

### Open decisions

- **Where the server runs.** A small service beside the other things hosted for mckoss.com, or a Cloudflare Worker with its built-in database. Firestore would avoid backend code but adds a large library to an app that is otherwise small.
- **"Bought by"** as a field in the add form, or always the person adding.
- **Whether the existing phone-to-phone code stays** as an offline fallback once families exist. The plan above assumes it does.

## Proposed: other kinds of passes

**Status:** direction agreed, not designed in detail, not built.

### Direction

- The app becomes a **family pass manager**: any pass the family uses together, such as a museum membership, alongside the ferry passes.
- Ferry passes stay as built-in presets (20 and 10 rides, the screenshot reader, the WSF links).
- The app is not being renamed for now. It will move to its own subdomain of mckoss.com; see "Bringing in passes from the current app" above.
- Passes are not moved into Google Wallet. See "Considered and set aside" below.

### A general pass type

What differs from a ferry pass:

- **The ride count is optional.** A membership is unlimited until it expires, so the counter and "Use 1 ride" are hidden. A visit log ("Debbie visited Dec 5") stays possible.
- **More details to show.** Labelled fields such as member name, membership name, level and member ID, since staff may ask for them. The ID is not always the number in the code.
- **Notes**, for things like reciprocal admission elsewhere.
- **A link per pass**, in place of "Check on WSF" and the buy link.
- **Other code types.** Membership cards often use striped barcodes (Code 128) or PDF417 and Aztec codes. The app draws and reads only QR codes today, so this needs a barcode library.
- **Possibly a photo of the card**, for venues that want to see it. Photos are far larger than events, which matters for the sync server.

One real pass was checked: a children's museum membership. Its QR code holds only the nine-digit number printed under it, so the app can redraw the identical code. Today's app reads that number from a screenshot but nothing else, and files it as a vehicle pass with 20 rides.

### Ways to add a pass

- **Paste the number or scan the code**, as now.
- **A screenshot**, as now, with a general reader for layouts that aren't the ferry pass: find the code and the expiration date, and offer the rest as editable fields.
- **An Apple Wallet file (`.pkpass`).** Built in 0.3.0 for ferry passes. When an issuer offers "Add to Apple Wallet", the download is a zip file containing `pass.json`, which states exactly what the app wants: the code's content and type, the organization, a description, the expiration date and every labelled field, plus the logo images. The app opens it entirely on the phone, with no server and without checking the file's signature. This is more reliable than reading a screenshot.
  - The person picks the file in the add form. Receiving it straight from the phone's share or "open with" list needs the share-target work in the backlog.
  - Still to do for other kinds of passes: keep the labelled fields and logo, and draw codes that aren't QR codes. Today a pass whose only code is another kind is read with a warning that the QR code shown may not scan.
  - An iPhone user can also send a pass from Apple Wallet as this kind of file.
  - It only helps when the issuer offers Apple Wallet. **WSF does**: a mobile pass can be downloaded in Apple Wallet format, so ferry passes can come in this way too, with paste and screenshot as the fallback.
  - Google Wallet imports the same file, so supporting it covers passes offered for either wallet in this form.
  - What a real WSF file holds (one passenger pass examined):
    - The pass number as a QR code, and the same number again as a PDF417 code.
    - The product name ("Mu-Cl Adult Passenger 10 Ride"), the expiration date as text (MM/DD/YY) and the order number, under the same labels the wallet screenshot shows.
    - **No rides left, and no update address.** Apple Wallet passes can name a web address the wallet uses to fetch changes; WSF's does not, so the file is no way to read the balance. The count still comes from what the phones record.
    - It is issued through a ticketing vendor's Apple Wallet account, not one of WSF's own.
- **An "Add to Google Wallet" link.** Google Wallet has no pass file; a pass arrives as a link. Some of these links carry the pass's details inside the link, which the app could read when the link is pasted in. Others carry only a reference to details held by Google, which it can't. Untested.

There is no way to read passes back out of Google Wallet, so a pass already saved there has to be added from its original file, email or a screenshot.

### Passes that can't be carried

- Codes that change every few seconds, and tap-to-enter passes. Only the issuer holds the secret behind them, so they can't be copied into any other app.
- Venues that accept only their own app.

### Considered and set aside

- **Building on Google Wallet.** The app's server could register with Google as a pass issuer, create a Wallet pass for each family pass and update its text when a ride is recorded. Set aside because the server and Google would both hold the pass numbers, it leaves out iPhones, rides would still be recorded in this app, and it needs Google's review. Wallet has no use counter, shared history or family group, so the app does not duplicate it.

### Open decisions

- Which barcode library, and how much it adds to the app's size.
- Whether to store a photo of the card, given its effect on sync.

## Backlog

- **Share to the app.** Register as a share target, so a pass screenshot can be sent to the app straight from the phone's share sheet. Needs a custom service worker to receive the shared file.
- **Read a pass from a PDF**, if WSF's ticket email attaches one.
- **Automatic sync** and **deleting a pass everywhere**: see "Proposed: online family sync" above. Until then, phones sync only when one reads the other's code or link, and a pass deleted on one phone comes back if another phone that still has it syncs.
- **Reminders** before a pass expires. A static site can't schedule notifications while closed, so this would need push or a calendar file to add.
