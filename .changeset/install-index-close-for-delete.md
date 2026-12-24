---
'@substrat-run/adapter-cloudflare': patch
---

K-68: behind `DIRECTORY_INSTALL_INDEX_WALKS` (off unless set), an app's delete closes its install index to new installs in the same step that reads it. Every install is therefore either counted by the delete or refused with a retryable `unavailable` that names the delete, with nothing written. The close is a one-minute lease. It is lifted when the delete ends, whatever its outcome, and lapses on its own if the delete never ends.
