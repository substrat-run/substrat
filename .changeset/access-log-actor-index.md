---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/kernel': patch
---

The directory's access log no longer keeps an index by actor, which no read outside the tests used: each logged read writes one row fewer.
