---
"@substrat-run/contracts": patch
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane": patch
---

An event edge always runs between the two apps' home scopes (K-64, #3625). Where a tenant has several live installs of an app, the earliest one sends and receives its events, as it already answers a peer call. Before, such an edge was refused as ambiguous and delivered nothing. An edge still waits while the home scope is suspended and several other installs are active. The options `homeScopeEnds` and `eventEdgeHomeScope` and the control plane's `EVENT_EDGE_HOME_SCOPE` are gone.
