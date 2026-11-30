---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/cli": minor
"@substrat-run/control-plane": patch
---

A named environment can be given connections of its own (D-83, #3530 step 6), a provider's sandbox for instance, as a choice its owner makes per environment: `substrat environment effects <name> own-connections` (`PUT /verticals/:slug/environments/:name/effects`). Its scope may then store, bind, poll and charge through connections it owns, and a vertical-defined connector's routed event goes through them. It never uses the tenant's connections, which are production's, and every other outside effect stays off. Without the choice, or once it is taken back with `… none`, the environment causes no outside effects, as every preview. Production's connections and doors do not change.
