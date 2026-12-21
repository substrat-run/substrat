---
'@substrat-run/adapter-cloudflare': minor
---

K-68 step 3f (B2): behind `DIRECTORY_TENANT_CLAIMS=registry`, off by default, the directory registry decides a tenant's creation (it leases the id and slug before the row is written and confirms them after) and its removal (it tombstones the id and frees the slug before a reap empties the rows).
