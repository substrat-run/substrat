---
'@substrat-run/control-plane-api': minor
'@substrat-run/router': patch
---

The wire readiness report compares, per deployment, the requests the router dispatched with the `wire` lines its entry wrote, and names a version whose entry wrote none; the router's request line names the deployment it dispatched to.
