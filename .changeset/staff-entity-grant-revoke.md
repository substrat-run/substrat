---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane': patch
'@substrat-run/console': patch
'@substrat-run/dashboard-web': patch
---

Staff can take back one per-entity grant from the control plane (#4586): `HostAdmin.revokeEntityGrant` on both hosts, `DELETE /tenants/:tenantId/scopes/:scopeId/entity-grants` (staff and the platform service only), and the staff client's `revokeEntityGrant`. On the shared control plane the revoke is made in the app's own deployment over `/internal/entity-grants/revoke`; an app built before it is refused `unavailable` until it is pushed again. A K-21 tombstone, idempotent, and audited as `revokeEntityGrant`, which the console's review queue and the dashboard's activity now show.
