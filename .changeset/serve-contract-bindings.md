---
'@substrat-run/contracts': minor
'@substrat-run/cli': minor
'@substrat-run/control-plane-api': patch
---

`substrat serve --peer` binds the apps it serves by contract: an app that uses a contract is admitted by the served app that offers it, as a tenant's install is. `contractUseMisfits` says where an offer does not fit a use. `serve` also runs a served app's declared build in that app's own directory, so a peer with a build starts.
