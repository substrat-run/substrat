---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/vertical-host": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/contract-tests": minor
---

The platform drain reads a scope's pending intents in bounded pages (#4183): `ScopeHost.listPlatformRequestPage`, `readPendingPlatformRequestPage`, a paged answer on the vertical's pending route, and `VerticalClient.listPlatformRequestPage`, which reads an older deployment's whole list as one page.
