---
"@substrat-run/adapter-cloudflare": patch
---

The directory reads a tenant's page of a mirrored table (the backfill's and the comparison's) as an index range: an index on (tenant_id, key) for 21 tables, built once by the directory, and one `IN` in place of an `OR` for `lifecycle_revisions` and `peer_bindings`, so no page sorts or walks other tenants' rows (K-68 A2).
