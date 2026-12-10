---
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

K-68: the cross-tenant index — one D1 database of tenants and hostnames, written whole per tenant snapshot and read by two staff routes (`/cross-tenant-index/tenants`, `/cross-tenant-index/hostnames/:hostname`) that answer 501 until a binding exists.
