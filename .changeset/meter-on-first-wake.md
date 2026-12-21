---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contracts': patch
'@substrat-run/control-plane': patch
---

A tenant's meter can be read on its due-work object's first alarm of a UTC day (K-69), beside the pass's daily snapshot, and `GET /meters/days/compare` sums the two per day. Behind `METER_ON_WAKE`, on in TEST only.
