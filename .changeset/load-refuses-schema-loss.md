---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contract-tests': minor
---

A restore, import or move that would leave a scope without a table, index, trigger or view it holds (or, on the pure host, that its applied migrations make) is refused before anything is dropped, naming what would go. A governed restore can go ahead with `acceptSchemaLoss: { reason }`, which the admin row records. A move into a facet refuses a scope holding a view.
