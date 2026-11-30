---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

Scope types on a host (#2993): `provisionScope` takes a `scopeType`, fixed for the scope's life. The pure SQLite host, given a surface that declares types, runs on each scope only its type's modules (migrations, operations, consumers, schedules). The Cloudflare host refuses any type but `home` until it runs them. New contract suites `scopeTypesContractSuite` and `untypedScopeTypeContractSuite`.
