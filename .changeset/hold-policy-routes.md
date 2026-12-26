---
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/vertical-host": patch
---

The routes that deliver a scope's lifecycle and revoke one entity grant or one capability (`lifecycle`, `entity-grants/revoke`, `capabilities/revoke`) are held by the supervisor like the other transfer routes: with the signed relay on, each reaches the scope only with the control plane's signed call, for the arguments it was signed for.
