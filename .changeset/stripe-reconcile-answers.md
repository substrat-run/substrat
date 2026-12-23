---
'@substrat-run/connector-stripe': minor
'@substrat-run/control-plane': patch
---

A Stripe payment check that fails is answered with its status and who failed, rather than thrown, and its words never carry a key; a checkout Stripe no longer has is marked by the check that found it.
