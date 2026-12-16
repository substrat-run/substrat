---
'@substrat-run/control-plane': patch
'@substrat-run/adapter-cloudflare': patch
---

K-69: a scope's own wake drains its platform requests wherever the control plane binds the drain object, and the tenant due index is noted into, read and nudged from wherever it is bound. `SCOPE_WAKE_PHASES` now names only the lake drain (`events`; `platform-requests` is accepted and changes nothing), and `TENANT_DUE_INDEX_NOTES` is no longer read. Both were on in production since 9 and 11 December with no rollback.
