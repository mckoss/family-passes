# Changelog

All notable changes are listed here. The app follows [Semantic Versioning](https://semver.org/).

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
