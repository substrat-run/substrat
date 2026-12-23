---
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
'@substrat-run/dashboard-web': patch
---

Deleting a team in the dashboard now deletes its tenant on the platform too, and is retried until it has. `POST /tenants/:tenantId/delete` is new; a deleted tenant's credentials can no longer publish, and it is not charged for later months.
