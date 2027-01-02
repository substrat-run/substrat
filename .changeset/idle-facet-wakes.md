---
'@substrat-run/adapter-cloudflare': patch
---

An idle scope that runs as a facet no longer wakes 30 seconds after each sweeper visit: a visit that writes nothing sets no alarm. A scope's alarm no longer stores its wake record again when nothing in it changed.
