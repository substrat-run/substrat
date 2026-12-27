---
'@substrat-run/adapter-cloudflare': patch
---

A supervised scope that was deleted or never provisioned is no longer woken: a call that finds no scope takes back the alarm it wrote itself, and a completed deletion drops the alarm that stands.
