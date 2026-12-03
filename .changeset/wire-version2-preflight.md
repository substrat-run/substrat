---
'@substrat-run/control-plane-api': patch
---

`wireVersion2Preflight` folds every page of one wire readiness walk into a fail-closed recommendation for the router signing `substrat-wire/2`. It holds on a missing or unreadable page, a moved or unknown confirming walk, and any v1-only, unknown or unconfirmed record.
