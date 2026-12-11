---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-host': minor
---

A connector can try a typed credential without holding it: `injectsCandidate: true` on an `injectedConnector` hands `probeCandidate` only the fields that are not secret, and the platform injects the rest for that one call. Opt-in, and it needs credential injection, which is off in every environment.
