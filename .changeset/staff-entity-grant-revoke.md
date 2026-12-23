---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/console': patch
'@substrat-run/dashboard-web': patch
---

Staff can take back one per-entity grant from the control plane (#4586): `HostAdmin.revokeEntityGrant` on both hosts, `DELETE /tenants/:tenantId/scopes/:scopeId/entity-grants` (staff and the platform service only), and the staff client's `revokeEntityGrant`. It reaches a scope whose tuples the host holds; on the shared control plane an app's scope is refused `unavailable`, with nothing written, until the control plane can reach the app's deployment. A K-21 tombstone, idempotent, and audited as `revokeEntityGrant`, which the console's review queue and the dashboard's activity now show.
