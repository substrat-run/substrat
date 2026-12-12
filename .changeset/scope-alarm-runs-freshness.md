---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': patch
---

Where `SUBSTRAT_CADENCE_DUE=alarm` puts a scope's due work on its own alarm, the sweeper's pass now leaves the scope's freshness checks to that alarm too. The alarm records a verdict when a window lapses or the heartbeat is due, and a commit wakes it when a type it last judged stale may be fresh again. `checkFreshness` takes `{ alarmRunsFreshness }` for that; a host or sweeper older than it judges every pass, as before.
