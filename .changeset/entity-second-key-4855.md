---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

An entity can need a second key (K-85). `ctx.requireKey(entity, key)` marks it, and `ctx.releaseKey(entity, key)` takes the mark away; only a caller holding the key on the entity may do either. A check of any key on the entity, or on anything beneath it, then also needs the marked key on the marked entity, and a refusal names that key (`requires` on the decision). `ctx.relink` refuses to move anything off a marked part for a caller who does not hold the mark's key, whatever the operation checked. `ctx.page`, `ctx.search`, the scope-wide history walks, the attachment routes and search, and live reads leave out what is beneath a mark the caller does not pass, and `ctx.grantedEntities` answers `incomplete` with the reason `requirement` instead of `all`. An entity with no mark above it, and a scope with none, behave as before. `entityRequirementContractSuite` holds both adapters to it.
