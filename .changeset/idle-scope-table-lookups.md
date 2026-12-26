---
'@substrat-run/adapter-cloudflare': patch
---

A scope looks its own tables up by name instead of scanning `sqlite_master`, so a wake, a sweeper visit and the control plane's pass read a handful of rows rather than the whole schema each time.
