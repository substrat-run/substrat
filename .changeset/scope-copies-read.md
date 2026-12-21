---
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

Staff can read a scope's whole copy ledger with `GET /tenants/:tenantId/scopes/:scopeId/copies`: every script it names as holding a copy of the scope, with each entry's state and role. Read-only and staff-only, so the scripts a scope may still hold data in can be checked before any of them is deleted.
