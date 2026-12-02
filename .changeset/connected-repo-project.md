---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
'@substrat-run/builder': patch
'@substrat-run/dashboard': patch
---

A repository connected with the dashboard's one-click CI setup becomes the vertical's project repository when the vertical has none, with the branch and directory it was set up with, so a pinned revision build fetches from it (#2953). The control plane reads and sets it at `/tenants/:tenantId/verticals/:slug/repository`, held to the tenant's own verticals; an existing project is kept as it is, and the setup says which repository it builds from.
