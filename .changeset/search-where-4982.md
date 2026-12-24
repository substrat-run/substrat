---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
---

`ctx.search` takes `where: { sql, params }`, a bound condition on the source row (aliased `src`) applied before the limit, so rows a caller may not see never fill a ranked page.
