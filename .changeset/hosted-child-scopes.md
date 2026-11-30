---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane': patch
---

Child scopes on the hosted path (#2995, K-64): the Durable Object host and the hosted directory keep a scope's parent link, a deployed vertical's scope object holds its own (`childOf` on `/internal/provision`, answered back), `getChildScope` opens there, and the control plane drains `provision-child`. Archiving a parent archives its children in one directory unit. Every control-plane reap path reaps a parent's children first, and the hosted directory refuses a parent's reap until they are. A new scope of a type other than `home` is refused without a parent, a copy excepted. `listScopes` filters by `parentScopeId`.
