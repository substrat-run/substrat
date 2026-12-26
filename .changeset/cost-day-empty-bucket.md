---
'@substrat-run/contracts': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/kernel': patch
---

The cost rollup no longer loses a whole day, or a row, when Cloudflare answers a name as an empty string (an R2 bucket or action, a script, namespace, object, or container application or instance): it is counted in the platform's own share under `(account)` or `(unnamed)`. An empty bucket, script, object or container name is the platform's own; an unnamed R2 action keeps its bucket's attribution, as class A. Every dataset's first page now has no lower bound, so an empty name is not left out.
