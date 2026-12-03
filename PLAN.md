# Plan and backlog

## Open questions

### Fetching the rides left from WSF

**Status:** not built. The count in the app is kept by hand.

The app is a static page, and a browser won't let a page read another site's responses unless that site allows it, so it can't query the WSF store (`wave2go.wsdot.com`) directly. The options:

1. **Assisted (built):** "Check on WSF" copies the pass number and opens the store; the rider reads the count and uses "Correct count".
2. **Proxy:** a small server-side function fetches the pass's balance and returns it to the app. This needs:
   - a WSF page or endpoint that shows a pass's remaining rides from the pass number alone, with no login and no captcha (**not yet confirmed**; the store wasn't reachable from the build environment);
   - somewhere to run it, and care not to log pass numbers, since the number is the pass.
3. **If the balance needs a login:** a proxy would have to hold WSF credentials, which is not worth it for this.

Next step: with the store open in a browser, find where a pass's remaining rides appear, and whether that page works from the pass number alone. That decides between 2 and staying with 1.

## Backlog

- **Share to the app.** Register as a share target, so a pass screenshot can be sent to the app straight from the phone's share sheet. Needs a custom service worker to receive the shared file.
- **Scan with the camera.** For a pass on paper or on another screen. The camera scanner in qrcode-builder could be brought over.
- **Read a pass from a PDF**, if WSF's ticket email attaches one.
- **Sync between phones**, if more than one person presents the same passes. Until then, the backup file moves passes between devices.
- **Reminders** before a pass expires. A static site can't schedule notifications while closed, so this would need push or a calendar file to add.
