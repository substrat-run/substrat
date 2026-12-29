---
'@substrat-run/control-plane-api': patch
---

A shipped access-log batch is stored under a name of its own: its first and last id and a short digest of its ids. Two batches with the same first and last id are kept as two objects. Retention still dates objects stored under the earlier name.
