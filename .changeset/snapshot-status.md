---
'@substrat-run/control-plane-api': minor
---

Add a staff-only, read-only `GET /tenants/:tenantId/scopes/:scopeId/snapshots/:snapshotId/status` for a snapshot handed to a store job (`snapshotStoreJobs`, #2854): it answers `copying`, `staged`, `finished`, `failed` or `unknown` from the job record, the fork's row and its copy ledger, and changes none of them.
