---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/cli': patch
'@substrat-run/adapter-cloudflare': patch
---

A control plane opens supervised scopes, and apart from them supervised brokers, for the apps it names (`scopeFacetApps` and `brokerFacetApps` replace `scopeFacets`), and never refuses an app the facet it already runs. `substrat push` names the app and the setting when it is told no.
