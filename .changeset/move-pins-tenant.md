---
'@substrat-run/adapter-cloudflare': patch
---

A move into a scope facet pins the supervisor's tenant on its final load step, from the tenant it read from the source's receipt, so a scope that is idle when it moves runs its due work; a scope moved earlier is pinned by the sweeper's next pass. `moveScopeIntoFacetLocal` no longer takes a `tenantId` option: the move's tenant is always the source's own receipt.
