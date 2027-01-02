---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/contracts': patch
---

A scope that a move between scripts has loaded and not yet opened takes no move between its object and its facet until it is served there. A facet rollback asked for before the scope went to another script stops when the scope comes back, and is asked for again.
