---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane': patch
---

The directory backfill fills only a table newly added to the mirror (or switched off and on again), instead of every table for every owner; each owner keeps the table fills its object holds, counted only while stamped with its own fill's start.
