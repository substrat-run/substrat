---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/kernel': minor
'@substrat-run/vertical-host': patch
---

A scope whose app binds no sweeper now runs all of its recurring work from its own alarm: schedules, purges, job runs, executor retries and freshness checks. `VERTICAL_SWEEP_NET=retired:<apps>` on the control plane does the same for an app that still binds one. Without it, an app that binds a sweeper works as before.
