---
'@substrat-run/contracts': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/cli': patch
---

A masked export carries no stored idempotency results or job records, and empties the platform's other free-text cells (errors, a request's result, link labels, file names). Payload fields are masked by name only. The file is for looking, not for putting back.
