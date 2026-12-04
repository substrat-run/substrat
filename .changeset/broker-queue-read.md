---
'@substrat-run/adapter-cloudflare': patch
---

A supervised delivery broker serves its queue read (`deliveryQueue`) without arming its alarm first, as it serves its other reads.
