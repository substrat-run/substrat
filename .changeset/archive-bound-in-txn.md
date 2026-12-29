---
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/contract-tests': patch
---

Archiving an install checks its contract bindings again in the archive's own transaction, so one made while the archive is under way refuses it (#4401).
