---
'@substrat-run/contracts': minor
'@substrat-run/cli': minor
---

`substrat push` carries each import's declared receiver policy in the manifest's `importDelivery`, outside the permission registry, and `importDeliveryOfManifestJson` reads it back from a stored manifest.
