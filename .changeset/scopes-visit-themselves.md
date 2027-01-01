---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': patch
---

A scope whose app binds no sweeper now runs all of its recurring work from its own alarm: schedules, purges, job runs, executor retries and freshness checks. An app that binds one works as before.
