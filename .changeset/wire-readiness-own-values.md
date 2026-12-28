---
'@substrat-run/control-plane-api': minor
---

The wire readiness report says, for each script, whether its record holds values of its own in place of the shared credentials (`perDeployment`, a flag, never the digest), and counts them per page (`perDeployment.holding`, `shared`, `unknown`).
