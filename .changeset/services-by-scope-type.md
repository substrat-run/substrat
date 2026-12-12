---
'@substrat-run/vertical-host': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/contract-tests': patch
---

A vertical's service accounts are minted and seated only in the roles the scope's type has, so a scope whose type lacks one of them now provisions and reconciles instead of failing every time. A host answers the question with `scopeTypeHasRole`.
