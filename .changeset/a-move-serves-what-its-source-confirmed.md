---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': patch
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane-client': minor
---

A moved scope is served only from the move's own copy, and only where that holds what the source confirmed: writes are refused while the route changes (503, `scope_moving`, send again), and the old copy takes none after it.
