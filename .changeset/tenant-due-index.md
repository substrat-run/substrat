---
'@substrat-run/adapter-cloudflare': minor
---

A tenant due index for K-69's safety net (#3540). `defineTenantDueIndexDO` keeps one row per tenant with the earliest time any of its due-work rows is due. It selects the tenants overdue past the hour a bounded page at a time (`overdue`), and says how far behind they are (`lag`). Both are reads: nothing is woken, armed or run. `defineTenantDueWorkDO` takes an optional `index`, which it notes its earliest row into after every arm and clear. A failed note is logged and never thrown. Without `index`, nothing changes.
