---
"@substrat-run/kernel": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/adapter-sqlite": patch
"@substrat-run/control-plane-api": patch
---

`recordConnectionUse` takes the connection's tenant as an optional last argument, as the connector-state calls do, and a vertical connector's state, lease, binding and use calls name it (K-68).
