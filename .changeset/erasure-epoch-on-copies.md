---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contract-tests': minor
---

A scope copy records the scope's erasure epoch, read before its first page (`scopeBackup.erasureEpoch`, optional). `HostAdmin.bumpScopeErasureEpoch` moves the epoch by one, and an unfenced `shredSubject` calls it after the rows changed. `wholeCopySinceArchive` takes the epoch and counts only a copy carrying it.
