---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
---

A host can declare its role definitions in code (`declaredRoles` on `defineScopeDO` and `SqliteScopeHost`, with a switch read at every check): inside a scope a check and a role door's bound read the declared definition instead of the stored one, a check at the tenant node keeps the stored one, and the set is refused at load if it breaks the reserved-key rule. `declaredRolesContractSuite` holds both hosts to it.
