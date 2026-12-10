---
'@substrat-run/control-plane-api': minor
---

An install binds each contract its app uses to a live install that offers it, as its peer binding for that install's app (`POST /tenants/:tenantId/scopes/:scopeId/contract-bindings`), refusing what the plan refuses, two installs of one app, and a different choice than a binding already held. Archiving an install a contract binding names is refused.
