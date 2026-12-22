---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contracts': patch
'@substrat-run/control-plane-api': patch
---

A copy of a scope that keeps taking writes completes, also when a table has a unique index on an expression or when rows are rewritten faster than the copy catches up. The scope's own code reads the copy, so rebuild an app to get this. A copy that is still refused says why and what to do.
