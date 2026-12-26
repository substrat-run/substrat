---
'@substrat-run/contracts': minor
---

A region's app env carries one plain value, `SUBSTRAT_REGION_UNAVAILABLE`, naming what that region does not offer (`ai`, `files`, `mail`, `telemetry`), and `regionLacks(env, what)` reads it, so a host that meets the missing binding can say so. The bindings themselves stay absent. A script on Cloudflare never has the value.
