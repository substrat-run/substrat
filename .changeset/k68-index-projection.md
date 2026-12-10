---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane': patch
---

K-68: a tenant's directory object projects itself into the cross-tenant index from its alarm, at most every four minutes and only after a write, behind `CROSS_TENANT_INDEX_PROJECT` (off by default).
