---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

The control plane can point a named app's scope facets at the egress gate (`FACET_EGRESS_APPS`, set in no environment): the uploader writes `SUBSTRAT_FACET_EGRESS=gate` on such an app's release that carries a scope facet, and refuses the upload when no gate is bound with the version's declared hosts or the release carries no facet exit.
