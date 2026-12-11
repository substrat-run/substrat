---
"@substrat-run/kernel": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/control-plane-api": patch
---

The connector-state calls take the connection's tenant as an optional last argument (`ConnectionOfTenant`); the hosted directory refuses a call naming a tenant the connection does not belong to, and the control plane's connector paths name it where they hold the connection.
