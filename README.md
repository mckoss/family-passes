# Family Passes

A web app for a family that shares passes. It was made for Washington State Ferries multi-ride passes, and also holds any other pass, such as a museum membership or a punch card, with notes and a photo of the card. Each phone shows a pass's QR code for the terminal scanner and keeps count of the rides left, which the pass itself doesn't show. Linked phones stay in step by themselves: a ride used on one shows on the others, with who used it.

No account, no ads, no cookies; just an anonymous visit count. It installs to the home screen and works offline. What a family shares online is encrypted on the phones; the server cannot read it.

**Live:** https://family-passes.mckoss.com/ (the app itself is at [/app/](https://family-passes.mckoss.com/app/))

This is a personal tool and is not affiliated with Washington State Ferries or WSDOT. It was called WSF Pass Manager before 0.4.0.

## Features

- **Add a pass from WSF's Apple Wallet file.** WSF offers each mobile pass as an "Add to Apple Wallet" download (a `.pkpass` file). Tap "Choose a wallet file", pick it (the picker asks for wallet files, and opens in Downloads where the browser allows), and the number, type, name, rides, expiration date and order number are filled in exactly as the file states them. It works offline and on any phone; no Apple device is needed.
- **Or from a screenshot.** Tap "Choose a screenshot" to pick one in the phone's photo picker, or paste an image of the pass (for example its page in a wallet app):
  - the pass number is read from the QR code;
  - the name, number of rides and expiration date are read from the text.

  Everything can be corrected before saving. Reading happens on the device; the image is never uploaded.
- **Or paste the pass number.** A new vehicle pass starts with 20 rides and a passenger pass with 10; both are editable.
- **Present at the terminal.**
  - A large black-on-white QR code, regenerated from the stored number, in dark mode too.
  - The screen stays awake while a pass is showing.
  - With more than one pass (typically one for the car and one for extra passengers), tabs switch between them.
- **Count rides.**
  - Every pass has one "Use 1 ride" button. For several people walking on, tap it once for each.
  - Right after a use, an Undo button beside it takes that ride back.
  - Every use is listed with who recorded it and when, and can be undone.
  - "Correct count" sets the rides left to what WSF shows; Edit changes everything else.
- **Archive used-up passes.** A pass with no rides left offers "Archive pass".
  - Archived passes are listed apart, folded away under the passes in use, on every phone in the family.
  - An archived pass can still be checked on WSF and its count corrected, and it can be moved back.
- **Other passes.** Choose "Other" in the add form for a pass that isn't a ferry pass: a membership, a punch card, a library card.
  - It needs only a name. A number, an expiration date and a count are optional.
  - With a number, the app shows it as a QR code. With a count ("Uses on the pass"), it counts uses down like rides.
  - A code that isn't a QR code (a striped barcode) can't be drawn. Add a photo of the card for those.
- **Notes and a photo, on any pass.**
  - Notes hold whatever else is worth having: the member's name, the level, where the pass is accepted.
  - A photo of the card shows on the pass and opens full screen. The app shrinks it to at most 300 KB and redraws it, which also leaves out where it was taken.
  - "Crop photo" keeps only the part that matters: drag the corners of a frame over the photo, or tap the photo to bring the nearest corner there.
  - If the photo shows the card's QR code and the form has no number yet, the number is filled in from it.
- **PIN lock.** Settings → "Set a PIN" (4 to 12 digits). The app then asks for the PIN each time it is opened, and after it has been out of view for more than a minute.
  - The PIN is kept on the phone as a salted hash and isn't shared with the family.
  - Five wrong tries in a row start a wait that doubles with each further wrong try.
  - A forgotten PIN can't be recovered: "Forgot your PIN?" erases this phone's copy of the passes, and the phone joins the family again.
  - It is a lock on the app's screen, not encryption of what the phone stores.
- **Your name.** The app asks once who uses this phone ("Mike", "Debbie") and saves that name with each ride.
- **Three pages.** A bar at the bottom of the screen leads to Passes, History and Family. Each is a page with its own address, so the browser's Back button moves between them.
- **A family.** "Family" → "Invite your family members" on one phone, which turns sharing on and shows the first invitation; "Invite a family member" for each further phone.
  - An invitation is a QR code or a link. It works once, for 24 hours.
  - From then on passes, rides left and the history are the same on every phone, and catch up whenever a phone is online. A ride used with no signal is sent later.
  - A pass added on one phone appears on the others, with who added it, its notes and its photo. A pass deleted on one leaves the others.
  - A family can store 25 MB on the server, which is at least 80 photos. The Family page shows how much is used.
  - "Linked phones" lists the family's phones and removes one, such as a lost phone.
- **History.** One page for the whole family.
  - It lists the family's members, each with what they have used and their phones. From there you can invite someone, remove a phone, or go to the Family page.
  - Under them is everything that was done, newest first: rides used, counts corrected, passes added and phones joining, each with who it was and when. Choose a person to see only their part.
  - It is worked out from the passes on the phone, so it works offline. A pass that was deleted takes its history with it.
  - A recovery code, shown once, gets the family back in if its only phone is lost or replaced.
  - There is no login. See [Privacy](#privacy) for what the server holds.
- **Copy passes between phones without a family.** "Sync with another phone" shows a QR code holding this phone's current passes and their ride history. It needs no connection.
  - The other phone reads it with "Scan a code", or with a link sent by message ("Send as a link").
  - Histories are combined, not overwritten: if two people each used a ride since they last synced, both rides count, and both phones end up with the same number.
  - A scan copies one way. To bring two phones up to date with each other, each scans the other's code.
  - Expired passes aren't sent. A history too long for one code is spread over several.
  - A photo is too big for a code. The pass arrives without its picture, and says so.
- **Expiration.** Passes that expire within 14 days, have expired, or are empty are flagged.
- **Check against WSF.** "Check on WSF" copies the pass number and opens the WSF store, where you paste it to see or reload the pass. "Correct count" then sets the rides left to what WSF shows.
- **Buy or reload.** The list links to the WSF store's multi-ride page. The link is editable in Settings in case WSF moves it.
- **Backup.** Save all passes, with their photos, to a JSON file and restore it. Restoring merges the same way syncing does, and reads backups from the old WSF Pass Manager. The file is not encrypted.
- **Offline.** A service worker caches the app after the first visit, and it can be installed. Saved passes, their QR codes and ride counting all work with no network.

### What it does not do

- **It does not fetch the rides left from WSF**, and can't: WSF's store blocks automated access. The count is what the phones have recorded, so it is only as good as everyone tapping "Use a ride". See [PLAN.md](PLAN.md).
- **It does not buy or reload passes.** It links to the WSF store.
- **It cannot take a pass back.** A phone that was removed from the family, or was sent a code or link, keeps the pass numbers it already has, and the number is all a terminal needs. Share only with people you'd hand the pass to.

## The old address is retired

This app used to be WSF Pass Manager at `mckoss.com/wsf-pass-manager/`. That address no longer opens. Passes saved there were kept by the browser for that address and cannot be reached from this one, so add them again here from the wallet file or a screenshot. A backup file saved from the old app can still be restored: in this app choose Settings → restore that file. If the phone is in a family, the restored passes reach the other phones too.

## Privacy

- **Passes stay on the phone.** Without a family, nothing leaves it.
- **With a family, what is shared is encrypted on the phone first.** The first phone makes a random family key. Pass numbers, names, notes, photos, ride counts and history are encrypted with a key derived from it before upload.
- **The family key never reaches the server.** It passes from phone to phone inside an invitation or the recovery code, in the part of the link after `#`, which browsers don't send to servers.
- **The server holds** encrypted events and encrypted photos, an ID per family, per phone and per photo, and hashes of each phone's access token and of invitation and recovery codes. Like any server it also sees network addresses and when and how much each phone sent. It cannot work out a pass number, a name or a count, or see a photo, from any of that, and neither can anyone who copies its database.
- **Whoever has an invitation or the recovery code can join** and see the passes. Invitations expire; the recovery code works until it is replaced or cancelled.
- **If every phone is lost and there is no recovery code, the shared data is gone.** Nobody can recover it, which is the other side of the server not being able to read it.
- **A family nobody has used for 18 months is deleted from the server.**
- **The site and the app keep an anonymous visit count** through the shared [mckoss.com](https://mckoss.com/) analytics script: the page, the browser's language and screen size, and the referring site. It sets no cookies. Its tag drops everything after `#` from addresses, since invite and recovery links carry the family key there, and records the title as "Family Passes", since a pass's page is titled with its name.

The protocol is in [docs/family-protocol.md](docs/family-protocol.md), and the design and its limits are in [PLAN.md](PLAN.md).

## Development

Needs Node 22.18 or later. The server has no dependencies and Node runs its TypeScript directly.

```bash
npm install
npm run dev        # the app, on a local dev server (calls to /api go to localhost:8080)
npm start          # the server: the built site and the family API, on port 8080
npm test           # unit tests (vitest): the app, the server, and the two together
npm run e2e        # end-to-end browser tests (Playwright) against the real server
npm run typecheck  # type-check the app, the server and the tests
npm run build      # type-check, then build the landing page and the app into dist/
```

To work on family sync locally, run `npm start` in one terminal (it keeps its database in `data/`, which is gitignored) and `npm run dev` in another. `npm run dev:landing` serves the landing page by itself.

The service worker is only generated by `npm run build`. Use `npm run build && npm start` to test offline behavior.

### The site

| Address | What | Built from |
| --- | --- | --- |
| `/` | The landing page: what it is, how to install it, how to invite the family, privacy | `landing/`, by `vite.landing.config.ts` |
| `/app/` | The app | `index.html` and `src/`, by `vite.config.ts` |
| `/api/` | The family sync API | `server/` |

A link that carries a family invitation to `/` is passed on to `/app/`.

### Server settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | Port to listen on |
| `STATIC_DIR` | `dist` | The built site |
| `DATA_DIR` | `data`, or the Railway volume | Where the SQLite file goes; `:memory:` keeps nothing |
| `TRUST_PROXY` | on when on Railway | Take the client address from the proxy's headers, for rate limiting |
| `ALLOWED_ORIGINS` | none | Other origins whose pages may call the API |
| `RATE_LIMIT_REQUESTS`, `RATE_LIMIT_JOINS` | `120`, `10` | Requests a minute per address: all, and creating or joining a family |

On Railway the server refuses to start without a volume, because the container's own disk is wiped on every deploy.

### Tests

- **Unit tests** (`src/**/*.test.ts`, `server/*.test.ts`, vitest) cover ride counting and undo, merging two phones' histories, the sync-code format, expiration, the pass-text parser, the wallet-file reader and its zip reader, storage and QR output; the family keys and encryption, the messages phones exchange and the sync engine; and the server's API, limits, storage and static files.
- **`integration/family.test.ts`** runs the app's sync engine against the real server over HTTP, and checks that nothing readable reaches the server.
- **End-to-end tests** (`e2e/*.e2e.ts`, Playwright, phone-sized Chromium) run against a production build served by the real server. They cover:
  - adding, using, undoing, correcting, editing and deleting passes;
  - the on-screen QR code decoding back to the exact pass number;
  - reading a pass from an Apple Wallet file, online and offline, and refusing files that aren't one;
  - reading a pass from a screenshot, including one with no QR code;
  - cropping a pass's photo by dragging, by tapping and with the keyboard;
  - the name prompt, and who-and-when history;
  - a family across two and three phones (separate browser contexts): starting one, inviting and joining, rides, added and deleted passes reaching the other phones, working offline and catching up, linked phones and removal, the recovery code, and leaving;
  - two phones sharing a pass without a family, by link and by camera (a simulated one);
  - the WSF link, copying the pass number, and backup and restore;
  - the landing page, installability and full offline use.
- The tests draw their own pass screenshots and build their own wallet files at run time with made-up numbers. **Never commit a real pass number, pass image or wallet file:** the number is all a terminal needs to accept the pass.
- First run: `npx playwright install chromium` downloads the browser.

### Layout

| Path | Purpose |
| --- | --- |
| `src/passes.ts` | The pass model: ride events, the count worked out from them, merging, expiration |
| `src/sync.ts` | The sync-code format: passes and history as compact, link-safe text |
| `src/parsepass.ts` | Pulls the name, rides, expiration and order number out of recognized text |
| `src/pkpass.ts` | Reads an Apple Wallet pass file (`.pkpass`): the code, name, rides, expiration and order number |
| `src/crop.ts`, `src/cropui.ts` | Cropping a pass's photo: the frame's arithmetic, and the screen that shows it |
| `src/zip.ts` | A minimal zip reader for those files, using the browser's own decompression |
| `src/zipfixture.ts` | Test helper that builds wallet files; not part of the app |
| `src/scan.ts` | Reads a QR code from an image or the camera (`BarcodeDetector`, else [jsQR](https://github.com/cozmo/jsQR)) |
| `src/ocr.ts` | Reads text from an image with [tesseract.js](https://github.com/naptha/tesseract.js), loaded on demand |
| `src/qr.ts` | QR generation (via [`qrcode`](https://github.com/soldair/node-qrcode)) as SVG |
| `src/store.ts` | localStorage persistence, settings, backup files |
| `src/family/` | Family sync without the UI: keys and encryption (`crypto.ts`), the messages phones exchange (`ops.ts`), the API client (`api.ts`), and the engine that queues, sends and merges (`engine.ts`) |
| `src/main.ts` | UI wiring |
| `server/` | The server: the API (`app.ts`), SQLite storage (`db.ts`), rate limiting, static files, settings |
| `landing/` | The landing page |
| `docs/family-protocol.md` | The contract between the app and the server |
| `scripts/gen-icons.mjs` | Regenerates `public/favicon.svg` and the PNG app icons (needs Playwright) |

`scan.ts` and `qr.ts` are adapted from [qrcode-builder](https://github.com/mckoss/qrcode-builder), copied so this repo stands alone.

### Notes

- **Text recognition files.** tesseract.js loads its worker, WebAssembly core and English data by URL. `vite.config.ts` copies them from `node_modules` into `public/ocr/` (gitignored) at build time. They are not precached: a device downloads about 7 MB the first time it reads an image, and the service worker keeps them for offline use after that. Offline before that first use, the QR code is still read and the other fields are typed in.
- **Pass format.** A WSF multi-ride pass's QR code holds only the 22-digit pass number, as a version 1 code. The app stores the code's exact content and regenerates the same kind of code.
- **The count is derived, not stored.** A pass keeps a list of events (rides used, counts corrected), each with a time and a name, and the rides left are worked out from them in time order. That is what lets phones merge: the events are combined, an undo on either phone stays undone, and a correction replaces whatever came before it in time. Deleting a pass reaches the rest of a family; outside a family it is local to one phone.
- **Sync codes** (phone to phone, no family). The format is documented at the top of `src/sync.ts`. A code is a link to the app with the data after `#sync=`, which is never sent to a server and is removed from the address bar once read. Family invitations (`#join=`) and recovery codes (`#recover=`) are handled the same way.
- **Dates** are calendar days in the phone's time zone. A pass is treated as valid through its expiration date.

## Versioning

The app follows [Semantic Versioning](https://semver.org/). `package.json` is the single source of truth: its `version` is injected at build time and shown in the header. For each release:

1. Bump the version: patch for fixes, minor for new backward-compatible features, major for breaking changes. A breaking change includes anything that makes existing saved passes or backups unreadable.
2. Add an entry to [CHANGELOG.md](CHANGELOG.md).

## Deploying

The site runs on [Railway](https://railway.com/) as one service built from the `Dockerfile`, with a volume for the database.

- `.github/workflows/ci.yml` runs on every push and pull request: type checks, unit tests, a build, the end-to-end tests, and a build and start of the Docker image.
- Railway watches `main` with **Wait for CI** on, so it deploys a commit only after that workflow passes for it. `railway.json` names the Dockerfile and the health check (`/api/health`, which also reports the version).
- The version in the app's header and at `/api/health` tells you which build is live.

## License

Apache 2.0. See [LICENSE](LICENSE).
