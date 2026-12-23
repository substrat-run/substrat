---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/vertical-host': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

An app's deployment now holds a platform revoke to the tenant it was made for. A revoke of a per-entity grant (`/internal/entity-grants/revoke`) or of a capability (`/internal/capabilities/revoke`) naming a scope the deployment does not hold for that tenant is refused with a 409 and revokes nothing, where it used to act on the control plane's word alone. The capability revoke's tenant rides the query (`?tenantId=`), so an app built before it still revokes, and a control plane built before it is answered as before.
