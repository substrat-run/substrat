---
"@substrat-run/kernel": patch
"@substrat-run/adapter-sqlite": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane": patch
---

Deleting an app judges its slug-named scripts with one indexed read of the directory by script name (`HostAdmin.scriptHolds`) instead of reading every tenant, so the guard costs the same on a plane of any size and writes no access-log row per tenant. `DELETED_APP_GUARD_READS` is gone with the walk it capped.
