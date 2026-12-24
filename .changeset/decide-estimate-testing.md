---
'@substrat-run/vertical-host': minor
'@substrat-run/model-providers': minor
'@substrat-run/contracts': minor
---

A `decide` reply that reports no token usage is no longer free: its line counts the request bytes sent (`unit: 'request-byte'`) and is priced as an estimate, as `transcribe` prices audio. `scriptedDecisionBinding` moves to `@substrat-run/vertical-host/model/testing`, so a production entry cannot wire it in.
