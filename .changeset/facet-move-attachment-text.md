---
'@substrat-run/kernel': patch
'@substrat-run/adapter-cloudflare': patch
---

A scope's move into a facet, and back, carries its attachment text instead of queueing extraction again, so a scope holding attachments moves on its first try and stays searchable; the backfill queues again a row an earlier move left pending with no run.
