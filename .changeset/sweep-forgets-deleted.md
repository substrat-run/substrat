---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
---

A sweeper's pass drops a scope that was deleted without its being told, and no longer visits it every pass.
