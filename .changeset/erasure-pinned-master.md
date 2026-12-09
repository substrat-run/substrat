---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

An erasure at the app a tenant's people come from now reaches the apps that take their people from it when the tenant pushed them itself (K-63). Such a push registers `<tenantSlug>/<slug>`, while `substrat.people` names its master by the bare slug, and the fan-out compared the two exactly, so it found no dependent and left the person's login and seat rows in each. It now reads the two spellings as one app, by the rule peer calls already use.
