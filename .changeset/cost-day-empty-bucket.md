---
'@substrat-run/contracts': patch
'@substrat-run/control-plane-api': patch
---

The cost rollup no longer loses a whole day when R2 answers a bucket with an empty name: its requests and bytes are counted in the platform's own share under `(account)`, and an empty-named storage row is no longer left out of the read.
