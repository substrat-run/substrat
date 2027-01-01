---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

`HostAdmin.activateScope` takes `version`: the scope's version and its activation are one write, which lands only while the scope and what its app serves are what the caller read.
