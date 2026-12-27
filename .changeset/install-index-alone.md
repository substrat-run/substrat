---
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
---

K-68: `DIRECTORY_INSTALL_INDEX_READS=index` has an app's install index answer one app's fleet list, the scope types its installs hold and a promote's reconcile count alone, with the directory's copy compared in shadow by counts. The read is refused as `unavailable` rather than answered from the copy when `DIRECTORY_INSTALL_INTENTS` is off or the index cannot be read, and, while an install of the app is being added, every read of one app's installs naming no tenant is refused unless it names itself a display read (`ScopeFilter.unsettled`). A walk over an app's installs in pages (a push's bound-use checks, the fleet walk's inventory) compares `HostAdmin.appInstallsMark` before its first page and after its last, and reads its pages again up to three times while the mark moves before it is refused. Off unless set.
