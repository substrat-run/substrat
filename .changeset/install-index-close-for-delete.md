---
'@substrat-run/adapter-cloudflare': patch
---

K-68: behind `DIRECTORY_INSTALL_INDEX_WALKS` (off unless set), an app's delete closes its install index to new installs in the same step that reads it. Each close is its own one-minute lease, and the index stays closed while any lease is live. A close is lifted when its delete ends, whatever the outcome, and lapses on its own if the delete never ends. The directory times the close on its own clock and refuses the delete if the close answered too late for its lease. With `DIRECTORY_INSTALL_INTENTS` on too, every install is either counted by the delete or refused with a retryable `unavailable` that names the delete, with nothing written.
