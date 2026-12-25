---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

A person's stub now carries an optional `attachments()`: the files surface for the person the stub already acts as, so files need no bare `principal` argument. `ScopeHost.attachments(principal, …)` is deprecated in favour of it and still works unchanged.
