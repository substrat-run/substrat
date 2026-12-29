---
'@substrat-run/adapter-cloudflare': patch
---

A supervised scope's call that records a failed attempt answers with the retry's wake in it, so its supervisor stores that wake when the call answers rather than finding it at its next alarm.
