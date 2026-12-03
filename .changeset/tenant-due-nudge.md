---
'@substrat-run/adapter-cloudflare': minor
---

The nudge for K-69's safety net (#3540). `runTenantDueNudge` reads the tenant due index's overdue selection a bounded page at a time and asks each selected tenant's due-work object, once per run, to re-check itself with the new `recheck`. The object judges its own rows and alarm: it arms a lost alarm, drops a kind its deployment no longer owns, refuses a tenant it does not hold, and notes what it found, which corrects a stale index row. Nothing calls it, so no deployment's behaviour changes.
