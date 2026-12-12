# Changelog

All notable changes are listed here. The app follows [Semantic Versioning](https://semver.org/).

## 1.5.1

- **No more talk of reloading a pass**, which WSF doesn't offer. A used-up pass now just says "No rides left on this pass.", the store link reads "Buy a pass at WSF", and "Check on WSF" is described as a way to see the pass.

## 1.5.0

- **A used-up pass can be archived.** Once a pass has no rides left, "Archive pass" appears under its Use button.
  - Archived passes are listed apart, under "Archived passes" below the passes in use, and are left out of the tabs for switching passes.
  - An archived pass still shows its code, "Check on WSF" and "Correct count", in case its count was wrong. "Move back to passes" returns it to the list.
  - Archiving, and moving back, reach every phone in the family.
- **No more rider count on passenger passes.** The − and + buttons are gone, because they were too easy to hit by mistake. Use always takes one ride; for several people walking on, tap it once for each. Undo beside it takes back the last tap.

## 1.4.3

- **Undo is a small button right beside "Use"**, on the same row, in place of the line of text under it. It appears only after you use a ride or correct the count, and the Use button narrows to make room for it.
  - It takes back exactly that change, on that pass, and leaves when you open another pass or page.
  - On the narrowest phones it shows as an arrow (↶), so a walk-on pass's rider count, Use and Undo still fit on one row.

## 1.4.2

- **Using a ride is confirmed on the pass's page, under the Use button**, instead of in a pop-up. The line reads, for example, "Used 1 ride. 19 left." with an Undo beside it.
  - Its space is always kept, so nothing on the page moves when it appears, and it never covers the Use button.
  - It belongs to that pass's page. Opening another pass, or any other page, clears it, so its Undo can't reach a different pass.
  - Its Undo takes back exactly the ride it describes, and it stays until you leave the page rather than vanishing after a few seconds.
- Correcting a count is confirmed on the same line, with its own Undo, and so is "Undo last" in the history.

## 1.4.1

- **The site and the app keep an anonymous visit count**, using the analytics script shared by mckoss.com's sites. It records the page, the browser's language and screen size, and the referring site. It sets no cookies and never records the part of a link after `#`, which can hold the family key, or the page title, which can name a pass.
- The privacy section of the landing page, the app's footer and the README say so, in place of "no tracking".

## 1.4.0

- **A pass's photo can be cropped.** "Crop photo" under the photo opens it full screen with a frame over the part to keep.
  - Drag a corner, drag inside the frame to move it, or tap the photo to bring the nearest corner there. With a keyboard, the arrow keys move a corner.
  - A photo just chosen is cut from the picture as it came, so the part kept is as sharp as it can be, and cropping again can bring back what was cut away.
  - The photo of a pass that is already saved can be cropped too. In a family the cropped photo replaces the old one on every phone.

## 1.3.1

- **Adding a pass from a screenshot or a wallet file takes fewer steps.** "Read from a file" is now two buttons.
  - **Choose a screenshot** opens the phone's photo picker, with the newest pictures first, where it used to open the file browser.
  - **Choose a wallet file** asks for wallet files only, and opens in Downloads where the browser allows a starting folder.
  - A file chosen with either button is still read as what it is.
- The landing page says what the app keeps on the phone and what the phone's access code is used for, in place of "no cookies".
- The README and plan say the old address, `mckoss.com/wsf-pass-manager/`, is retired.

## 1.3.0

- **Family is a page of its own.** It used to open as a sheet over the list of passes. It now has its own address, like History, and the browser's Back button works with it.
- **A bar at the bottom of the screen** leads to the three pages: Passes, History and Family. It is on every page, a pass's page included. The Family tab shows a mark when a change is waiting to be sent or the last sync failed.
- The "Family" and "History" buttons under the list of passes are gone; the bar replaces them. History no longer has a Back button, for the same reason.
- Every page starts at its top when you switch to it.
- After copying passes in from another phone while on Family or History, the app shows the list of passes.

## 1.2.0

- **History page.** "History" on the list of passes opens one page for the whole family.
  - **Family members:** everyone in the family, with the rides each has used and their phones. You can invite a family member, remove a phone, or open the Family screen from there.
  - **What everyone did:** rides used, counts corrected, passes added and phones joining, newest first, each with who it was and when. Choose a person to see only their part; tap a line to open its pass.
  - It works offline, from the passes on the phone. Without a connection the phones' details wait until there is one.
  - A pass that was deleted takes its history with it, so it isn't listed.

## 1.1.1

- The links to the source code on the landing page point to the repository's new name, `mckoss/family-passes`.

## 1.1.0

- **Other passes.** Choose "Other" when adding a pass, for a membership, a punch card, a library card or anything else the family shares. It needs only a name; a number, an expiration date and a count of uses are optional. With a number it is shown as a QR code, and with a count its uses are counted down like rides.
- **Notes** on any pass, for what staff may ask: the member's name, the level, where it is accepted.
- **A photo of the pass.** Add a picture of the card to any pass. It shows on the pass and opens full screen. The app makes it small first (at most 300 KB). If it shows the card's QR code, the number is filled in from it.
- **Photos are shared in a family, encrypted.** A photo is encrypted on the phone with the family's key before upload, like everything else, and the server can't see it. A family can store 25 MB, at least 80 photos; the Family screen shows how much is used.
- **PIN lock.** Settings → "Set a PIN" (4 digits or more). The app then asks for the PIN each time it is opened, and after more than a minute out of view. A forgotten PIN means erasing this phone's copy and joining the family again.
- Backup files now include photos. A phone-to-phone code can't carry a photo, and says so.
- Phones still on 1.0.0 ignore "Other" passes and don't keep notes or photos, until they update themselves.

## 1.0.0

The first release called 1.0. Nothing about saved passes, backups or families changes format.

- "Start a family" is now "Invite your family members". It turns family sharing on and shows the first invitation straight away. "Invite a phone" is now "Invite a family member".
- An invitation now works for 24 hours, not 15 minutes. It still works only once.
- The landing page says the app is not only for ferry passes: any pass whose code is a QR code, such as a museum membership, can be kept in it and shared. It also says what doesn't fit yet (the ride counter is made for ferry passes, and striped barcodes can't be shown).

## 0.4.0

The app is now **Family Passes**, at https://family-passes.mckoss.com/.

- **Family sync.** Start a family on one phone and invite the others with a QR code or a link. Passes, rides left and the history then stay the same on every phone by themselves, and catch up after a phone has been offline. A pass added on one phone appears on the others; a pass deleted on one leaves the others.
- **Encrypted.** What a family shares is encrypted on the phones with a family key that never reaches the server. The server stores only encrypted data and cannot read pass numbers, names or counts. There are still no accounts or logins.
- **Linked phones.** See the family's phones, and remove one that was lost or replaced.
- **Recovery code.** A code to keep somewhere safe, for getting back in when the family's only phone is lost.
- **Who added a pass.** A pass's history starts with who added it, and shows the purchase date when the order number gives it.
- **A landing page** at the site's address explains the app, how to install it on an iPhone or Android phone, how to start a family, and what the server can and cannot see. The app itself is at `/app/`.
- **New icon:** three faces over a ticket.
- **Moving from WSF Pass Manager:** save a backup in the old app and restore it here. See the README.
- The site moved from GitHub Pages to a small server on Railway, which deploys `main` after the tests pass.

## 0.3.0

- Add a pass from WSF's "Add to Apple Wallet" download. Choose the `.pkpass` file in the add form and the pass number, type, name, rides, expiration date and order number are filled in from it. This is more exact than a screenshot, needs nothing downloaded first, and works offline.
- The add form's button is now "Read from a file…" and takes either a wallet file or a picture.

## 0.2.6

- PLAN.md corrected: WSF does offer its mobile passes as Apple Wallet files, so the planned file import covers ferry passes too. Nothing in the app changes.

## 0.2.5

- PLAN.md records the direction toward a family pass manager: a general pass type, adding passes from Apple Wallet files, and why it does not build on Google Wallet. Nothing in the app changes.

## 0.2.4

- PLAN.md says how passes move from this app into the planned family version: through the backup file. Nothing in the app changes.

## 0.2.3

- PLAN.md describes the planned online family sync. Nothing in the app changes.

## 0.2.2

- The README gives the app's real address, https://mckoss.com/wsf-pass-manager/.

## 0.2.1

- A pass's QR code no longer ends up partly under the header when the page scrolls back to it, which could happen on phones set to larger text.

## 0.2.0

- Share passes between phones. "Sync with another phone" shows a QR code with this phone's current passes and their ride history; the other phone scans it with its camera, or opens a link sent by message.
- Histories from two phones are combined rather than one replacing the other, so rides recorded on both are all counted and both phones arrive at the same number.
- The app asks for your name once and records it, with the date and time, on every ride and correction.
- An undone ride stays in the history, struck through, so the undo reaches other phones too.
- Pointing the scanner at a pass's own QR code starts adding that pass.
- Stored passes use a new format (a list of events instead of a count). 0.1.0 was never published, so there is nothing to migrate.

## 0.1.0

First version.

- Save Washington State Ferries multi-ride passes by pasting the pass number, or from a screenshot: the QR code gives the number, and the text gives the name, rides and expiration date.
- Present a pass as a large QR code, with the screen kept awake, and switch between passes with tabs.
- Count rides: one tap for a vehicle pass, a rider count for a passenger pass, with a dated history and undo.
- New passes default to 20 rides (vehicle) or 10 (passenger).
- Flag passes that are expiring, expired or empty.
- "Check on WSF" copies the pass number and opens the WSF store; "Correct count" sets the rides left by hand.
- Editable link to the WSF store for buying or reloading a pass.
- Backup to a JSON file and restore, merging by pass number.
- Works offline and can be installed.
