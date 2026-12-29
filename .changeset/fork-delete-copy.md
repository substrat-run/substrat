---
'@substrat-run/control-plane-api': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
---

`POST /tenants/:tenantId/scopes/:scopeId/delete` deletes a fork after a copy, under a confirmed `plan` if one is sent: it is refused, with nothing deleted, when the plan moved or no whole copy can be made (marked `copyRefused`). `withoutCopy: { reason }` then deletes it without one, and the audit entry keeps the reason (`deleteSnapshot` takes it). The copy is kept for `FORK_DELETE_COPY_DAYS` (30), and no route restores a deleted fork's copy. `DELETE` on the scope is unchanged and takes no copy. A newer client against an older control plane is refused and deletes nothing.
