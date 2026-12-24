---
'@substrat-run/adapter-cloudflare': patch
---

K-68: behind `DIRECTORY_INSTALL_INDEX_WALKS` (off unless set), an app's delete and the peer re-evaluation on a version or serving change also read the app's install index. A delete is refused while the index holds an install, has one being added, or cannot be read, and the directory's copy still refuses as before. The index's tenants are re-evaluated beside the copy's. Each difference between the two is logged as counts. An install intent is now settled by absence only when the directory confirms it, never because a projection lacks the scope. A rewind or restore of a tenant that is not cut over registers that tenant's installs first.
