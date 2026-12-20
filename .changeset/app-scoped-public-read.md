---
"@substrat-run/contracts": minor
"@substrat-run/cli": minor
"@substrat-run/control-plane-api": patch
"@substrat-run/vertical-egress": minor
---

An app's worker can read an address a person supplies with `publicReadLine`: https on every redirect, without credentials, capped and budgeted, with its `Content-Length` kept. The platform can enable public reads for named apps. A read that fails or is abandoned gives its budget back, and no error repeats the address.
