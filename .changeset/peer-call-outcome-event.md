---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
---

A queued call to another app reports back: when it ends, the platform writes `peer-call.done` or `peer-call.refused` into the scope that asked, so a consumer can act on it without polling (D-90).
