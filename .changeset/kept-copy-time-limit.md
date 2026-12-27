---
'@substrat-run/adapter-cloudflare': patch
---

A copy a scope's move or rollback left unserved, which no run will continue, is wiped by the scope's own wake once it has been left for a window (`facetMoveWake.keptCopyMs`, 15 minutes by default), under the scope's transition claim; a wipe that cannot run is retried with a growing wait and a bound.
