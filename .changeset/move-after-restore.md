---
'@substrat-run/adapter-cloudflare': patch
---

A scope that was loaded into its own object before (a restore, a copy) can be moved into its facet: the move's load keeps this store's own revision row at a rowid no source row can hold, so a source metadata row on the same rowid no longer stops it, and a round that deletes by rowid never removes the row.
