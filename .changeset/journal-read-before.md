---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contract-tests': minor
---

The intent-journal read takes an optional `before` (an id, exclusive) and returns the rows older than it, newest first, so a reader can page back past one window.
