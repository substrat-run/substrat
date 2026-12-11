---
"@substrat-run/kernel": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/adapter-sqlite": patch
"@substrat-run/control-plane-api": patch
---

`recordConnectionUse` takes the connection's tenant as an optional last argument, as the connector-state calls do, and the platform's pass hands each connector sweeper the tenant of the connection it sweeps (`of`). A vertical connector's calls and every sweep name it (K-68).
