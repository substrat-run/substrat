---
'@substrat-run/connector-planima': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

Planima runs over the one connector call contract: its probes are calls the control plane makes in its own process, and its sweep answers in the `sweep-connection` role's shape. `sweepPlanimaConnection` reads every binding of a connection in one call and answers what each scope lands, and the platform lands it, writing each scope's cursor only once all its pages landed. Every Planima function is handed one connection instead of a `ScopeHost`: `bindPlanimaScope` takes a binding door, `listPlanimaBindings`, `unbindPlanimaScope` and `planimaConnectionActivity` take the connection's state, and `syncPlanimaScope` and `sweepPlanimaPlan` are replaced by `readPlanimaScope` and `sweepPlanimaConnection`. `@substrat-run/control-plane-api` adds `connectionBindingDoor`, `landConnectionSweep` and `sweepFirstPartyConnection`.
