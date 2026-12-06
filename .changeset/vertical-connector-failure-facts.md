---
'@substrat-run/vertical-host': patch
'@substrat-run/control-plane-api': patch
---

A vertical-defined connector's failed answer carries its HTTP status and who refused; behind `VERTICAL_CONNECTOR_FAILURE_FACTS` (off by default) the control plane settles a routed event by that status, and never takes the vertical's word that the platform refused.
