---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': patch
'@substrat-run/demo-ticket0': patch
---

A scope runs its work due by event from its own alarm, with no scope sweeper in between (#3540). Once a pass has left that work to the alarm, the alarm runs it through the vertical's own host, the one `mountPlatformSurface` registers under the new `SCOPE_DUE_HOST_KEY`, so the host's door still holds the tenant, the lifecycle, the kill switch and the rewind hold. Until then, or when a bundle gives the scope no host, the alarm asks the sweeper, as before. The sweeper's pass stays the safety net. Behind the same switch as before (`SUBSTRAT_PURGE_DUE=event`), off by default.
