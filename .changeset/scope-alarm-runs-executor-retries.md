---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': patch
---

Where `SUBSTRAT_CADENCE_DUE=alarm` puts a scope's due work on its own alarm, the sweeper's pass now leaves the scope's executor retries to that alarm too, and drains first attempts only. The alarm is armed for each retry as it is written, and runs it through the vertical's own host. `drainDue` takes `{ alarmRunsRetries }` for that; a host or sweeper older than it drains every retry, as before.
