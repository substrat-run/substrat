---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
---

A host can hold its entitlements as a constant of its code (`declaredEntitlements` on `CloudflareScopeHost`, `defineScopeDO` and `SqliteScopeHost`, with a switch read at every gate): while on, the entitlement gate answers from the declared keys alone, a key they do not name is refused though a grant is stored, and no stored grant is read. `declaredEntitlementsContractSuite` holds both hosts to it.
