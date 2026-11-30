---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

contracts: the store envelope's version 2 (K-67) adds the actor line after the operation: `app` or `person:<kid>:<hmac hex>` for the caller audience, `platform` for the platform audience. `verifyScopeStoreCall` accepts both versions, and signers still send version 1 unless told otherwise. `SCOPE_STORE_ACTOR_HEADER` names the header on which a store entry hands its driver the actor.
control-plane-api: both store entries, TypeScript and Python, accept both versions and hand the driver a version 2 call's signed actor on `x-substrat-store-actor`. No header the caller sent reaches the driver, so a version 1 call arrives with no actor.
control-plane: ships the uploader that gives a store script the entry that verifies both versions.
