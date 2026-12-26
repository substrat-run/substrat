---
'@substrat-run/adapter-cloudflare': patch
---

A supervised scope that was deleted or never provisioned is left with no alarm by a call that finds nothing there: the call's pre-arm is taken back, so such a scope is never woken.
