---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
---

The directory lake gets a projection of each admin- and access-log row: ids, statuses and counts are kept, and typed text, names and outside identifiers are left out (#3481).
The access log's methods are a closed list, `ACCESS_LOG_METHODS`, and both hosts record only those.
The admin log is no longer pruned to its window, and the directory answers its history even when lake reads are on.
