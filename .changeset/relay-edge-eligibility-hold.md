---
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
---

A pure host's relay edge now settles an event its app is not owed, and holds a tenant whose answer is unknown, before time to live runs, so neither stops another tenant's lane.
