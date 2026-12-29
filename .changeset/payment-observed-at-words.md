---
'@substrat-run/contracts': patch
---

A payment outcome's `observedAt` is described as what it is: when the connector looked. It does not order two deliveries; `status` does, since it only moves forward.
