---
'@substrat-run/kernel': minor
'@substrat-run/contracts': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': minor
---

Scope types on the Durable Object (#2993): one `ScopeDO` class fixes a scope's type in its own storage at provision and runs on each scope only its type's modules. The hosted host records the type in the directory, `provisionScopeLocal` and `/internal/provision` take a `scopeType` (answered back once fixed), and a copy or a sibling takes its source's type. A scope's record carries `scopeType` when it is not `home`. On both hosts, a role that a vertical declares on other scope types only is refused at the scope-role doors.
