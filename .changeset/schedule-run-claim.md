---
'@substrat-run/kernel': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/contract-tests': patch
---

Callers that overlap on one scope (a pass, the scope's own alarm, a manual call) run a due schedule once rather than once each: a run takes an in-memory claim on its schedule where every caller meets (the scope's own object, or the SQLite host), and reads the last run again under it. The claim lapses after `scheduleClaimMs` (default 15 minutes), and a run is still recorded only after it has happened, so a run lost midway is run again.
