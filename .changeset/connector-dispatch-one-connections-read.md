---
'@substrat-run/contracts': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': patch
'@substrat-run/control-plane-api': patch
---

A connection read can ask for a scope's own connections and the tenant's together (`ownerScopeOrTenant`), never another scope's; a routed event to an app-defined connector reads its connections with it once.
