---
'@substrat-run/connector-scrive': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

Scrive runs over the one connector call contract: its probes and dispatch are calls the control plane makes in its own process, and every Scrive function is handed one connection (its credential, a recorded `fetch`, its own state and the doors the call needs) instead of a `ScopeHost`. `registerScriveConnector(host, options)` is gone: a host that runs the connector registers `scriveRegistration(options)` through `registerFirstPartyConnector` from `@substrat-run/control-plane-api`, which also exports the connection doors (`firstPartyConnectionDoor`, `openFirstPartyConnection`, `deliveryConnectionOf`) the sweep, the callback and a reconcile are now handed.
