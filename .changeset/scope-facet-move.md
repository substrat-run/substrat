---
'@substrat-run/adapter-cloudflare': minor
---

Track B: move an existing scope's data into a facet and back, in the corrected order (copy with a capture, check, fenced tombstone, then the route), with a per-scope record of the class and a move started by the scope's own wake. Off by default: a host routes and moves only when given `supervisedScope`, and a scope moves itself only under `SUBSTRAT_SCOPE_FACET_MOVE=on`.
