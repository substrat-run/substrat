---
'@substrat-run/control-plane-api': minor
---

Add the install review read (`GET /tenants/:tenantId/install-review`): what a version of an app asks of the tenant that installs it, with a digest over all of it, for a listing's approval and an installer to read. Its owner and staff read it for any one version, a pending one included, at `GET /verticals/:slug/versions/:id/install-review`.
