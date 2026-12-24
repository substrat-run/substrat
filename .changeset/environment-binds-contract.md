---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contract-tests': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

A named environment is bound for a contract as its app's install is, to its pair and never to production (D-83, D-89). `scopeContractBindingsIn` answers a scope's contract bindings: an install's are the tenant's own rows, and a named environment's scope is bound, for the same contracts, from every environment of a bound app whose pair it is, read by the edge rule its calls already follow. Both hosts' `contractBindingsTo`, a cut-over tenant's object and the event relay read it, so a call, a queued write and an event taken through a use reach an environment's pair by the contract, and nothing is stored for it. An environment's binding never takes more personal data, or acts as the person more, than production's install's use does, and the relay lists an environment's bound subscribers from its pair. Whatever moves production's binding (made, narrowed or cleared, its caller's version, its caller archived or returned, a pair) re-seats the environments bound from it: the pure host in the same call, the hosted directory on the tenant's due work, whose alarm runs the environment's seat (`environmentScopesOfAppsIn`, `environmentScopesBoundFromIn`). Hosted, an environment is bound for a contract only while the tenant's reconciles run from its alarm (`RECONCILE_OWNER`); with it off the directory and the relay bind a named environment for no contract, and a define or a serve of an app taking part in a contract binding says so (`ENVIRONMENT_CONTRACT_BINDINGS_WAIT`).
