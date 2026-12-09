---
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
---

Installing an app that takes its people from another app of the team (K-63) now lets the person choose which install of that app it takes them from, when the team has several. `POST /tenants/:t/scopes/:s/people-master` takes an optional `{ "targetScopeId" }` naming the chosen install, binds it when it is a live install of the master in the tenant, and refuses it with `409` otherwise; a binding already held is still never replaced. The dashboard's install form asks **People from** when there is a choice to make, and a resume of an install that stopped part-way asks again.
