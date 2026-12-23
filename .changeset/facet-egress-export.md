---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

A release whose scopes run as facets is uploaded with the platform's own exit to the egress gate (`SubstratFacetEgress`, named by contracts' `PLATFORM_FACET_EGRESS_ENTRYPOINT`), exported by the platform entry over any export of that name in the app's entry. Nothing reaches it until a deployment switches its facets onto the gate (`SUBSTRAT_FACET_EGRESS=gate`), which no upload does.
