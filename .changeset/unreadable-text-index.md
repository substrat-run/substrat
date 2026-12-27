---
'@substrat-run/kernel': patch
'@substrat-run/contracts': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
'@substrat-run/control-plane-api': patch
---

A scope holding a text index whose content table is gone can be listed, exported, backed up, copied, moved and restored again. The index is left out and named (`unreadable` on the table listing, `unreadableIndexes` on a dump, a dump page and a copy estimate) and logged once; every other table is copied in full, and a table that cannot be read still fails the read, and so does an index whose content table is still there. A backup's record and listing (`unreadableIndexes`), the copy's and the restore's audit rows name what was left out, so a copy is not read as whole.
