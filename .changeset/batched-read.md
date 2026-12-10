---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': patch
---

Many declared reads in one request: `ScopeStub.readTogether`, and `POST /api/reads` for an app that mounts its operations with `reads: true`. The request's log line names each read and how it ended.
