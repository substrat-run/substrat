---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/cli": minor
"@substrat-run/router": patch
"@substrat-run/dashboard": patch
---

A scope-store call needs a proof an operation minted (K-64, #2996). A vertical declares the permission key each store operation is called under on its permission surface (`definePermissions({ stores: [{ binding, operations: { <operation>: '<key>' } }] })`); the keys are in `PERMISSIONS.md` and the permission digest, and `substrat push` refuses a declared scope store with no keyed operation. An operation calls `ctx.storeProof(binding, operation)`, which checks the key and records a proof in its own transaction, and host code passes it as the third argument of `getScopeStore(...).invoke(operation, input, proof)`. The store's door spends it on the scope's queue before the call (one call, by the same principal, within a minute) and refuses a call without one; the router refuses a call that carries none. Breaking for a caller of `StoreStub.invoke`, which now takes the proof.
