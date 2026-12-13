---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': patch
'@substrat-run/control-plane-api': patch
---

`HostAdmin.endImpersonation` takes the session's tenant (K-68): named, the hosted directory reads the session where that tenant's records are kept, and a session of another tenant is unknown. The dev connector paths name their connection's tenant on a bind, a sweep and a dispatch's recorded calls.
