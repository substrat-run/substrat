---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

The install preflight finds a tenant's install of an app it pushed itself. Such a push registers `<tenantSlug>/<slug>`, while `calls` and `people` name the bare slug, so the preflight reported the app the version calls, or takes its people from, as missing while the tenant ran it. It now looks it up under both spellings, as the peer call resolves it, and reads each install's major under the name it is registered as.
