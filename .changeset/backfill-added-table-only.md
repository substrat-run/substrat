---
'@substrat-run/adapter-cloudflare': patch
---

The directory backfill fills only a table newly added to the mirror (or switched off and on again), instead of every table for every owner; each owner keeps the table fills its object holds.
