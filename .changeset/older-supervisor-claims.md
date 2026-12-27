---
'@substrat-run/adapter-cloudflare': patch
---

A scope in a facet behind an older supervisor no longer fails a schedule pass or a subject read on a method the supervisor lacks: it answers as an older object does.

Until the app is redeployed, overlapping callers may run such a scope's schedule or executor attempt twice, as before the claim existed.
