---
'@substrat-run/adapter-cloudflare': patch
---

K-68: behind `DIRECTORY_INSTALL_INTENTS` (off unless set, with `DIRECTORY_INSTALL_INDEX`), an install is registered in its app's install index before the scope row that adds it to the app commits. The index never lists an intent, settles it with its tenant's next projection, and asks for that projection from its own alarm once the intent's lease has passed. An index that cannot be reached refuses the new install with `unavailable` and writes nothing.
