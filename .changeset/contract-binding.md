---
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

An install binds each contract its app uses to a live install that offers it, as its peer binding for that install's app (`POST /tenants/:tenantId/scopes/:scopeId/contract-bindings`), refusing what the plan refuses, two installs of one app, and a different choice than a binding already held. Archiving an install a contract binding names is refused, through the archive route and through an app's own archive request, and so is moving it onto another app. `GET /tenants/:tenantId/scopes/:scopeId/bound-installs` answers that refusal before anything is removed: the dashboard's Delete reads it first, and Retire, there and in the console, archives before it releases a hostname. Deleting an organization clears the bindings between apps that hold each other, so none of them keeps serving, and logs one it could not take down.
