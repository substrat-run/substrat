---
'@substrat-run/control-plane-api': minor
---

Provisioning or reconciling an app takes turns with moving it to another script: either is refused with a 409 while the app is being moved, or when it was moved meanwhile.
