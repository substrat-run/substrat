---
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

Every signed call the control plane makes to a deployment names the tenant and scope it is for, so each one that changes state can be verified on its signature alone.
