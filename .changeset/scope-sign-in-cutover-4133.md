---
'@substrat-run/adapter-cloudflare': patch
---

Directory cut-over (off by default): a scope's recorded sign-in is written in the tenant's own directory object first for a tenant cut over to it, so a sign-in delivery to such a tenant no longer fails (K-67, K-68 step 3e).
