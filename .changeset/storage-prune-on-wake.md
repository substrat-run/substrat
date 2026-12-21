---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

A tenant's alarm can prune its own storage samples past retention after its meter reading of the day, and only once the directory lake holds a copy (`pruneTenantScopeStorage`, three new lake data sets for the samples). Behind `STORAGE_PRUNE_ON_WAKE`, on in TEST only.
