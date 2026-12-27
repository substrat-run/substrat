---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
---

K-68: `DIRECTORY_INSTALL_INDEX_READS=index` has an app's install index answer one app's fleet list, the scope types its installs hold and a promote's reconcile count alone, with the directory's copy compared in shadow by counts. The read is refused as `unavailable` rather than answered from the copy when `DIRECTORY_INSTALL_INTENTS` is off or the index cannot be read, and a read that must not lack an install (`ScopeFilter.settled`, which the store-script retention now asks for) is refused while an install of the app is being added. Off unless set.
