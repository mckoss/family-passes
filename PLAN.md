# Plan and backlog

## Decided

### Fetching the rides left from WSF: not possible

Investigated for 0.2.0. The count can't be read from WSF by this app, with or without a proxy:

- **From the page itself.** The store (`wave2go.wsdot.com`) sends no cross-origin permission headers, so a browser won't let a page on another site read its responses.
- **Through a proxy.** The store is behind a Cloudflare managed challenge ("Just a moment…", HTTP 403 with `cf-mitigated: challenge`). A server-side fetch gets the challenge, not the page. Getting past it would mean defeating WSF's bot protection, which this project won't do.
- **Public API.** WSDOT's ferries API (`wsdot.wa.gov/ferries/api/`) covers fares, schedules, terminals and vessels. It has nothing about passes.

So the count comes from what the phones record, kept in step by family sync or phone to phone, and "Check on WSF" plus "Correct count" covers the occasional check against the real balance. Revisit only if WSF publishes an API for pass balances.

## Built: online family sync (0.4.0)

A family links its phones once, and each phone then stays up to date by itself:

- A ride recorded on one phone shows up on the others, with who used it.
- A pass added on one phone appears on the others, with its QR code. A pass deleted on one phone leaves the others.
- The history shows who added each pass, and the purchase date when the order number gives it.
- Nobody logs in. There are no accounts, emails or passwords.
- The server never sees a pass number, a name or a ride count.
- A family can see which phones are linked and remove one.
- A recovery code gets a family back in when its only phone is lost.

Everything still works offline. A phone records rides locally and catches up when it is next online.

The exact formats, calls and limits are in [docs/family-protocol.md](docs/family-protocol.md). This section records the design and why.

### How it works

- **One family key.** The first phone makes a random 256-bit family key. It only ever travels from phone to phone, in an invitation or the recovery code, in the part of a link after `#`, which browsers do not send to servers.
- **Two values from the key.** A channel ID, which the server sees and files the family's events under, and an encryption key, which it never sees.
- **Encrypted events.** Everything shared is encrypted on the phone before upload. The server keeps a numbered list of encrypted blobs per channel.
- **Each phone has its own access.** The server gives every phone its own token and keeps only a hash of it. That is what lets one phone be removed without the others doing anything.
- **Invitations** work once and for 24 hours. The server keeps a hash of the code, never the code.
- **The recovery code** is an invitation that does not expire and can be used again. A family has at most one; making a new one or cancelling it stops the old one.
- **Because the family key is random,** nothing depends on pass numbers being hard to guess, and no slow key derivation is needed.

### What a phone sends

Three kinds of message, each encrypted:

| Message | Contents | Effect on other phones |
| --- | --- | --- |
| Pass | The pass's details, who added it and when, and the ride events that are new or changed | Merged into the pass with that number, as phone-to-phone sync merges |
| Remove | The pass number and the time | The pass leaves the list, unless it was added again after that time |
| Device | The person's name on that phone | Names the phone in "Linked phones" |

A phone works out what to send by comparing its passes with a record of what the family already has. Any way of changing a pass on a phone (using a ride, editing, restoring a backup, reading another phone's code) is therefore shared without special handling.

### How it differs from the first design

- **Undo stays a mark on the ride event,** not a separate event. A pass message carries the changed event, and merging keeps an event undone if either copy has it undone.
- **Ride events are still identified by time and name.** Random event IDs were not needed: the server's own ID per upload makes a retry safe, and two people with the same name recording a ride in the same millisecond is not a real case.
- **No "bought by" field.** Whoever adds the pass is recorded as adding it. The purchase date comes from the order number.
- **Joining shares both ways** without asking: the phone's passes go to the family and the family's come to the phone.

### The server

One small Node service with no dependencies (`server/`), on Railway, storing SQLite on a volume. It serves the landing page and the app as well as the API, so everything is one origin.

- **What it stores:** channel IDs, device IDs with hashes of their tokens, hashes of invitation and recovery codes, encrypted events with the time they arrived, and encrypted photos under their IDs.
- **What it can see:** those, plus the size and timing of events and network addresses. Not pass numbers, names, counts, which pass an event is about, or which person a phone belongs to.
- **Limits:** request, event and photo sizes, events and phones per family, 25 MB stored per family, and requests per address. Requests that change anything are accepted only from the app's own origin.
- **Retention:** a family with no activity for 18 months is deleted. Passes expire well inside that.
- **Refuses to start on Railway without a volume,** so a misconfigured deploy cannot quietly lose every family.

### Limits to be clear about

- **A removed phone can still ride.** It keeps the numbers of passes it already received, and the number is all a terminal needs. Only WSF can cancel a pass. Removal stops new passes and later ride updates from reaching it.
- **Removal relies on the server.** The removed phone still holds the family key; the server refusing its token is what cuts it off. Someone with both a removed phone and a copy of the server's data could read later events. Re-keying the family on every removal would close that, at the cost of much more machinery, and is not planned.
- **Anyone in the family can add events, remove phones and replace the recovery code.** There are no roles. This matches the trust that already exists: everyone holding a pass number can spend it.
- **The recovery code is as good as membership** for as long as it exists. It is shown once, and the app says to keep it private.
- **No recovery code and no phone left means no way back.** The only copies of the key are gone. Passes are added again from the WSF emails or wallet files, and the ride history is lost.
- **Clocks.** Events are ordered by the time on the phone that made them. A phone with a badly wrong clock can put a correction in the wrong place.
- **One rare disagreement.** If one phone deletes a pass while another, offline, adds the same number again, some phones can end with the pass and some without. Adding it once more settles it.
- **On an iPhone, Safari and the home-screen app keep separate data.** A link tapped in a message opens in Safari, so the app tells people to join from inside the installed app.
- **A family's list of events only grows.** The cap is 20,000 events per family, which is years of use; compacting it is not built.
- **Linking needs a connection** on both phones. The phone-to-phone code keeps working offline and copies passes without linking.

### The old address (retired)

The old app at `mckoss.com/wsf-pass-manager/` stopped opening when the repository was renamed, and is retired. It and this app were separate sites to a browser, with separate storage, so nothing saved there can be read from here. A backup file saved from the old app before then can still be restored in this one. Restored passes join the family like any others, and restoring the same file on two phones changes nothing the second time, because passes match on their number and rides on their time and name. Passes from before 0.4.0 have no "added by", so their history starts with "Pass added".

### Considered and set aside

- **Hashing the pass number as the shared secret.** Zero setup: anyone who types the same number lands in the same channel. Set aside because a phone can't find a channel for a pass it hasn't been given yet, so new passes couldn't spread, and because access to a number can't be withdrawn, so there is no unlinking.
- **Accounts or passkeys.** They would solve recovery, but the aim is no login at all.
- **Re-keying on removal.** See the limits above.
- **A hosted database (Firestore) or a Cloudflare Worker.** Either would work; a small service beside the other things hosted for mckoss.com keeps the app free of a large client library and keeps the data in one SQLite file.

## Built: other passes, photos and the PIN lock (1.1.0)

### A general pass type

A pass can be of kind "Other": a membership, a punch card, a library card. What differs from a ferry pass:

- **Only a name is needed.** The number, the expiration date and the count are optional.
- **The count is optional.** With none, the counter and its buttons are hidden. With one ("Uses on the pass"), uses are counted down, recorded and undone like rides.
- **A pass with no number** is still matched between phones by number, so it gets a made-up one (`nocode-` and the pass's own ID) that is never shown or drawn.
- **Notes**, on any kind of pass, hold what staff may ask for: the member's name, the level, where it is accepted. Free text was chosen over a list of labelled fields: it covers the same ground with nothing to design or explain.
- **No WSF links** ("Check on WSF", the order number) on these passes.

One real pass was checked: a children's museum membership. Its QR code holds only the nine-digit number printed under it, so the app can redraw the identical code.

### A photo of the pass

Any pass can have one photo, for venues that want to see the card, and for cards whose code the app can't draw.

- **Made small on the phone.** The picture is scaled to at most 1600 pixels a side and saved as a JPEG of at most 300 KB, stepping the size and quality down until it fits. Redrawing it also drops what the camera wrote into the file, such as the place.
- **Cropped on the phone (1.4.0).** A frame over the photo marks the part to keep. A photo just chosen is cut from the picture as it came and then shrunk, so the kept part gets all the detail the size limit allows. A saved pass's photo is cut from the stored one and saved under a new ID, like any changed photo.
- **Kept apart from the passes.** Passes live in the browser's small key-value storage; photos live in IndexedDB. A pass names its photo by a random ID.
- **Shared encrypted.** In a family the photo is encrypted with the family's content key, bound to its ID and the family, and stored on the server as one blob. Phones fetch the photos they lack. The details are in [docs/family-protocol.md](docs/family-protocol.md).
- **25 MB per family** on the server, for its history and photos together, which is at least 80 photos. The app says when the family is full; the pass is still shared, and the photo follows once there is room.
- **Tidied up.** A photo no pass uses any more is deleted from the phone, and from the server by the phones that knew it. Each time the app starts it checks the server's list, sends again a photo the server has lost, and after a day deletes one that nothing uses.
- **In backups, not in phone-to-phone codes.** A backup file carries the photos. A QR code can't, so a pass copied that way arrives without its picture and says so.

Limits:

- **Phones running an older version** ignore a pass of kind "Other" and drop notes and photos from passes they do read. One of them editing a pass removes its notes and photo for everyone. The app updates itself, so this passes quickly.
- **A backup file is not encrypted.** It holds pass numbers and photos as they are.

### PIN lock

Optional, per phone: Settings → "Set a PIN", 4 to 12 digits. The app then asks for it at every start and after more than a minute out of view.

- **What is stored:** a random salt and the PBKDF2 hash of the PIN, never the PIN. It stays on the phone.
- **Wrong tries:** five in a row start a 30-second wait, which doubles with each further wrong try, up to 15 minutes. It survives a restart.
- **Forgotten PIN:** there is no way to recover it. "Forgot your PIN?" erases this phone's passes, photos and family link, after taking the phone out of the family if it can. The family's passes come back when the phone joins again; passes only this phone had are gone unless there is a backup.

What it is and isn't:

- **It is a lock on the app's screen,** against someone who picks up the unlocked phone.
- **It is not encryption of what the phone stores.** Encrypting with a key made from a 4-digit PIN would not help: there are only 10,000 PINs to try. Someone able to read the browser's storage directly is kept out by the phone's own lock, not this one.

## Built: the History page (1.2.0)

One page, `#/history`, for the family as a whole. It has two parts.

- **Family members.** Everyone who has a phone in the family, and everyone named in the passes' history, with the person using this phone first. Each shows the rides they used and their phones (how each joined, when the server last heard from it). The family is managed from here: invite a family member, remove a phone, or go to the Family page for the recovery code and leaving.
- **What everyone did.** Every ride, correction and added pass on the passes that are on the phone, and each phone joining, newest first. A row of names shows one person's part. A line about a pass leads to the pass. Fifty lines show at first, with "Show older" for more.

How it is made:

- **Nothing new is stored or sent.** The page is worked out from the passes' own events (`src/history.ts`) and the server's list of phones, which the Family page already used. So it needs no change to the protocol or the server, and works offline, where the people are known from the names the phones announced and the phones' details wait for a connection.
- **A deleted pass takes its history with it.** The history lives on the passes, and a removed pass leaves only a marker with no name on it. Keeping it would mean keeping a log beside the passes on every phone. Not done; the page says so.
- **Names are matched as written.** Someone who changes their name appears under both, the old one without a phone.
- **Order.** A ride's time is kept in whole seconds, so a ride is ordered by the end of its second: it is never listed as older than its own pass being added a moment before.

## Built: three pages and the bar at the bottom (1.3.0)

The app has three pages side by side: Passes (`#/`), History (`#/history`) and Family (`#/family`). A pass's own page (`#/pass/<id>`) is under Passes.

- **Family was a dialog** laid over the list of passes. It is a page now, so it has an address, the browser's Back and Forward work with it, and it survives a reload.
- **The bar at the bottom** is a `<nav>` of three links, with `aria-current="page"` on the one that is showing. It is on every page. Only a pass's page has a Back button, because only it has a page above it.
- **What stays a dialog:** things done in one go and then put away: adding or editing a pass, Settings, an invitation, joining, the recovery code, confirmations.
- **History still lists the family's members.** Both pages show the phones and can remove one; they share one list (`familyui.ts`), so they can't disagree.

## Not built: more for other passes

**Status:** ideas, not designed.

- **Other code types.** Membership cards often use striped barcodes (Code 128) or PDF417 and Aztec codes. The app draws and reads only QR codes; the others need a barcode library. Until then a photo of the card stands in.
- **A link per pass**, in place of "Check on WSF" and the buy link.
- **A general screenshot reader** for layouts that aren't the ferry pass: find the code and the expiration date, and offer the rest as editable fields.
- **A visit log** for passes without a count ("Debbie visited Dec 5").

### Ways to add a pass

- **Paste the number or scan the code**, as now.
- **A screenshot**, as now, with a general reader for layouts that aren't the ferry pass: find the code and the expiration date, and offer the rest as editable fields.
- **An Apple Wallet file (`.pkpass`).** Built in 0.3.0 for ferry passes. When an issuer offers "Add to Apple Wallet", the download is a zip file containing `pass.json`, which states exactly what the app wants: the code's content and type, the organization, a description, the expiration date and every labelled field, plus the logo images. The app opens it entirely on the phone, with no server and without checking the file's signature. This is more reliable than reading a screenshot.
  - The person picks the file in the add form. Receiving it straight from the phone's share or "open with" list needs the share-target work in the backlog.
  - Still to do for other kinds of passes: keep the file's labelled fields (as notes) and logo, and draw codes that aren't QR codes. Today a pass whose only code is another kind is read with a warning that the QR code shown may not scan.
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

## Backlog

- **Share to the app.** Register as a share target, so a pass screenshot can be sent to the app straight from the phone's share sheet. Needs a custom service worker to receive the shared file.
- **Read a pass from a PDF**, if WSF's ticket email attaches one.
- **Phones outside a family** still sync only when one reads the other's code or link, and a pass deleted on one comes back if another that still has it syncs. A family fixes both.
- **Compacting a family's events** once a family nears the 20,000-event cap.
- **Screenshots of the real app on the landing page,** in place of the drawings.
- **Encrypting the backup file** with a passphrase, now that it can hold photos.
- **Reminders** before a pass expires. A static site can't schedule notifications while closed, so this would need push or a calendar file to add.
