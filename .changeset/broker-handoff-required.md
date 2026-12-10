---
'@substrat-run/control-plane-api': minor
---

`brokerHandOffRequired`: a push whose version would still need the old delivery path (no platform broker, or scopes that do not hand a sweeper's report to it) is refused with the adapter-cloudflare release to update to. Off by default (K-74, #3473).
