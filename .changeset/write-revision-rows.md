---
'@substrat-run/adapter-cloudflare': patch
---

A plain INSERT, UPDATE or DELETE that wrote no row no longer advances the scope's write revision: a schedule or a sweep that finds nothing to do writes one row less for it. The revision still moves before any write whose rows are not known when it runs (RETURNING, several statements, schema changes).
