---
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
---

K-70: a tenant's reap destroys its admin archive key in the same transaction and keeps the tombstone, so the tenant's archive lives exactly as long as the tenant.
