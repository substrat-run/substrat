---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/vertical-host": minor
"@substrat-run/control-plane": patch
---

A scope can list its own live connections, bound or not (#4828): `listOwnConnections({ controlPlaneUrl, tenantId, scopeId })` in `@substrat-run/vertical-host` answers each one's `connectionId`, `provider`, `label`, `createdAt` and whether it is `bound`, so an app can find a credential an earlier disconnect left and revoke it. It is the bindings read asked with `connections: true` (`ownConnectionSummary` in `@substrat-run/contracts`), on the same route and with the same refusals. It never answers the credential, a revoked connection, the tenant's connections or another scope's.
