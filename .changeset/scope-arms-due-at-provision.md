---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': patch
---

A scope arms its own due alarm when it is provisioned or reconciled, rather than at its sweeper's first pass, where the bundle registers the vertical's own host and the sweeper says it leaves that work to scopes (`leavesDueWorkToScopes`). The platform's supplied sweeper carries the new answer.
