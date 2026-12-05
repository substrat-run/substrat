---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane': patch
---

adapter-cloudflare: the tenant due index keeps connections' rows apart from the tenants' (`noteConnection`, `overdueConnections`), and `defineConnectionSweepDO` takes an optional `index` to note into after every check, arm and clear. control-plane: behind `CONNECTOR_SWEEP_CHECK` (unset by default), the pass reads the index's overdue connections before walking every connection: `compare` still walks every pass, `index` walks once an hour as the fallback, and a stored connection is armed at its write.
