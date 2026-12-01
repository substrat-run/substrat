---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/connector-scrive": patch
"@substrat-run/control-plane": patch
---

A named environment given connections of its own (D-83, #3530 step 6) now sends Scrive's signing requests through a Scrive account of its own, and never the tenant's, which is production's. `ConnectorContext.connection(provider, { own: true })` opens the delivering scope's own connection alone, and `deliveryConnectionOf` and the control plane's Scrive dispatch take the same option. `HostAdmin.connectionSealingKeys` takes the scope the keys are for, and such an environment's scope seals to its own connection of a provider in place of the tenant's (`sealingKeysForReach`), on the pure host's `sealToConnection` and on every projection a hosted scope is handed. The upsert relay stores a Scrive account as the environment's scope's own (`scopeOwned.environmentOwnable`) and still refuses one for an install's scope. `environmentOwnableConnectionDoor` opens Scrive's sweep and callback through the scope the ledger names while it may make effects, and Scrive's door passes that scope (`open({ scopeId })`). An install's sealing, dispatch, sweep and callback do not change.
