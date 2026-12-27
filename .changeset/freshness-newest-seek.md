---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/adapter-sqlite': patch
---

A scope's freshness check finds the newest event of each type with one index seek, instead of reading every event the type has had.
