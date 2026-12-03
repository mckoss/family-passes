# Plan and backlog

## Decided

### Fetching the rides left from WSF: not possible

Investigated for 0.2.0. The count can't be read from WSF by this app, with or without a proxy:

- **From the page itself.** The store (`wave2go.wsdot.com`) sends no cross-origin permission headers, so a browser won't let a page on another site read its responses.
- **Through a proxy.** The store is behind a Cloudflare managed challenge ("Just a moment…", HTTP 403 with `cf-mitigated: challenge`). A server-side fetch gets the challenge, not the page. Getting past it would mean defeating WSF's bot protection, which this project won't do.
- **Public API.** WSDOT's ferries API (`wsdot.wa.gov/ferries/api/`) covers fares, schedules, terminals and vessels. It has nothing about passes.

So the count comes from what the phones record, kept in step by syncing phone to phone, and "Check on WSF" plus "Correct count" covers the occasional check against the real balance. Revisit only if WSF publishes an API for pass balances.

## Backlog

- **Share to the app.** Register as a share target, so a pass screenshot can be sent to the app straight from the phone's share sheet. Needs a custom service worker to receive the shared file.
- **Read a pass from a PDF**, if WSF's ticket email attaches one.
- **Automatic sync.** Phones currently sync only when one reads the other's code or link. Keeping them in step without that needs a server or a shared store (for example a small relay holding end-to-end-encrypted events for a family).
- **Deleting a pass everywhere.** A pass deleted on one phone comes back if another phone that still has it syncs. Expired passes are not sent, which covers the usual case.
- **Reminders** before a pass expires. A static site can't schedule notifications while closed, so this would need push or a calendar file to add.
