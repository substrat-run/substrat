---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/router': patch
'@substrat-run/vertical-egress': patch
---

connector-scripts.md §5.1: a `reconcile` placed on a connector's script lands through a door the router signs (K-58) for the call's script, tenant, scope, connection and record, kept in the connection's own state and closed when the call answers. Each landing carries its own nonce and lands once (`connectorLandingDoorClient`, `landThroughDoor`). As for a probe or a send (D-81), a reconcile reaches a script only where the script declares it enforces a binding carried in the call, which the reconcile carries. Off everywhere: no registration declares the placement and the door's bindings are set in no environment.
