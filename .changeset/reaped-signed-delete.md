---
'@substrat-run/adapter-cloudflare': patch
---

A signed delete retried on a warm object form whose storage a first delete already wiped reaches the delete again, instead of failing on the missing meta table until the object restarts.
