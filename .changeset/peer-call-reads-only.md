---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/vertical-host": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/router": patch
"@substrat-run/control-plane": patch
"@substrat-run/demo-todo": patch
---

An operation that only reads can say `query: true`, as one served by `GET` already does by its method. Behind a router switch that is off by default, another app's synchronous call made as that app may reach only such an operation, and a write in another app is queued (D-90).
