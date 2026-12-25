---
"@substrat-run/kernel": patch
"@substrat-run/adapter-sqlite": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane": patch
---

Deleting an app judges its slug-named scripts with one read of the directory by script name (`HostAdmin.scriptHolds`), answered through two new indexes, instead of reading every tenant, so the guard runs a fixed number of statements on a plane of any size, never gives up past a read cap, and writes no access-log row per tenant. `DELETED_APP_GUARD_READS` is gone with the walk it capped.
