---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/vertical-host": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/contract-tests": minor
---

One pending platform intent by id (`ScopeHost.getPendingPlatformRequest`, `readPendingPlatformRequest`, `id=` on the vertical's pending route, `VerticalClient.getPendingPlatformRequest`). The connect doors read the request they redeem this way instead of the scope's whole pending list; an older deployment's whole list is searched as before.
