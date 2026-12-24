---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': patch
'@substrat-run/control-plane': patch
---

`syncConnections` (and `/internal/connections/sync`) takes an optional `connectionId`: only that binding is polled, and only its own last minute refuses the call, so a scope can sync one of two bindings of one provider. A connection that is not of the provider and bound to the scope answers 404 in the same words whatever it is.
