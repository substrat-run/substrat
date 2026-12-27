---
'@substrat-run/adapter-cloudflare': minor
---

A supervised scope writes its alarm at most twice for a sweeper's visit and never for a call that only reads: a read on a warm facet is not armed, a pre-arm already due covers the calls behind it, only the alarm's own run moves the alarm later, and that run arms only when the runtime retries it.
