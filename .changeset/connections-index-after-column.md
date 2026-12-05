---
'@substrat-run/adapter-cloudflare': patch
---

A directory whose connections table predates the owner column and has no live-connection index starts again: the index is created after the column is added, not before.
