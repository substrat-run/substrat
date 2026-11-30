---
'@substrat-run/model-emit': minor
'@substrat-run/boundary-lint': minor
'@substrat-run/cli': patch
---

model-emit: `renderEntry` takes a `host` module, whose `configureHost(host)` runs inside the generated entry's `hostFor`, and hands a declared routes module `grantDeclaredShape`, which gives a person the bootstrap shape the provision module declares on a record a route has just linked to them. The generated entry exports `hostFor`.
boundary-lint: R10 reads the entry `substrat push` deploys, an authored `wrangler.jsonc`'s `main` when there is no `runtimeNeeds`, and exports that rule as `deployedEntryOf`.
cli: the `runtimeNeeds` hint names meridian's generated entry as the reference.
