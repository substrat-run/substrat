---
'@substrat-run/engine-invoicing': patch
'@substrat-run/engine-notifications': patch
---

Both engines take `@substrat-run/kernel` `>=0.227.0`, the first release whose `ModuleRegistration` carries the `receivedPayloads` they declare (#3751).
