---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

K-68: the staff team list and a hostname's claim are read from the directory registry — a summary row per tenant that the tenant objects project into it, and `GET /directory-registry/tenants` and `GET /directory-registry/hostnames/:hostname`, staff only and each on the access log (`listRegistryTenants`, `readHostnameClaim`).
