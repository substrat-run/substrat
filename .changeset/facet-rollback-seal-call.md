---
'@substrat-run/adapter-cloudflare': patch
---

A call held while a rollback seals the scope's facet is answered as unavailable, to be sent again, instead of failing as a migration error, and a rollback that stops by itself says that the facet still serves the scope.
