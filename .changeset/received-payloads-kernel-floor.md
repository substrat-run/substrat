---
'@substrat-run/engine-invoicing': patch
'@substrat-run/engine-notifications': patch
---

Both engines take `@substrat-run/kernel` `>=0.228.0`, the first published release whose `ModuleRegistration` carries the `receivedPayloads` they declare (#3751).
