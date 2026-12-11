---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/vertical-host': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
---

The cost ledger records both Durable Objects of a scope in an app that runs both scope classes, so a scope served from a facet is billed for all it uses. The app names both at `/internal/scope-object-id`, `VerticalClient.scopeObjectId` is now `scopeObjectIds`, and a scope recorded before its app ran the second class is asked again once the bill shows an object of it that belongs to nobody. Nothing changes for an app with one scope class.
