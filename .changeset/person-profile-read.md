---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/vertical-auth': minor
'@substrat-run/dev-issuer': minor
'@substrat-run/model-emit': minor
---

Module code reads the platform's profile copy of a person (K-63) with `ctx.personProfile(principal)`, read-only and scoped to the operation's own scope, through a reader each host is handed (`personProfiles` on `SqliteScopeHost` and `defineScopeDO`); the generated entry wires it to the tenant's identity directory. The profile answer also carries the person's address, kept in the same copy and removed by the same erasure.
