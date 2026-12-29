---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': patch
---

A first-party connector's scope sweep may carry a `door` and a `credentialBinding`, both optional, so it can be placed on the connector's own script and land through the door the router signs for the call, as a `reconcile` is. A script's declaration may say `sweepDoor`. A sweep carrying neither, and a script saying nothing, parse and run as before. A keyed connector's sweep is handed the connection's own state beside its scope's.
