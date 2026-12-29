---
'@substrat-run/contracts': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
---

A request that reaches a copy of a scope no longer served is refused with reason `scope_moved`, and the routes the platform mounts name the scope in `x-substrat-scope-moved`, so the router sends it once more to where the scope is served. A queued call refused that way stays pending for a later pass.
