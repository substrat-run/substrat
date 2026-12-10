---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
---

Where a child scope's type accepts `app`, the app reaches the child's store as itself (K-64, #2995): `getChildScopeStore` with `actor: { kind: 'app', moduleId }` spends a proof that module's system door minted in the child with `ctx.storeProof`, checked against the module's own `system:` grants there. The proof is recorded as the app through that module (`appStoreProofMinter`), a name no person's id can take: no person's door spends it, and a direct `getScopeStore` refuses it. Such a call carries no person's token. A child type that does not accept `app` refuses it, as for operations.
