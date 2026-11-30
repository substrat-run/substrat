---
'@substrat-run/vertical-host': minor
---

`workerDoor` takes `sites`: a request may select another scope of the routed tenant by `x-scope` or `x-site`, sign-in stays the routed scope's, and each provisioned scope is recorded in the tenant's site registry.
