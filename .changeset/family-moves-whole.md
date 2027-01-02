---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-client': minor
'@substrat-run/control-plane-api': minor
---

A bind or a preview push that takes a scope to another version's deployment takes its child scopes along, and the answer names them. It is refused while a child is suspended or still being set up, and the refusal names that child. Every move of a scope is now judged beside its parent and children in the write that makes it, and refused if one of them changed meanwhile. A child is made active only on its parent's deployment.
