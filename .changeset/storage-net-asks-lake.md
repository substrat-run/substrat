---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
---

The pass's storage-sample prune now leaves a sample table whole while its lake data set captures and the lake has not confirmed its old rows (`pruneDirectoryScopeStorageRows`). A directory restore from an older export loads only the samples still inside retention.
