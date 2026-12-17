---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
---

A supervised scope can hold the control plane's export, restore, rewind, redaction and delete to its own check of the control plane's version 2 signature, arguments included, behind `SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM`, off by default (#3466). The platform entry now hands the control plane's verified call envelope and signature on to the app's door. A held restore's dump travels once, in the signed body.
