---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
---

A child scope's store is reached through its parent's door (#2995, K-64): `getChildScopeStore` judges the parent link as `getChildScope` does, then spends a proof the same person minted in the child. The direct `getScopeStore` now refuses a child reached through its parent only on the Durable Object host too, as the pure host already did, and `childScopesContractSuite` holds both on both hosts.
