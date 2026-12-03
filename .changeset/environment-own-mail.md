---
'@substrat-run/control-plane': patch
'@substrat-run/control-plane-api': minor
---

A named environment given connections of its own can send its queued mail through a mail connection its own scope owns, never through the tenant's and never as the platform. Off by default: the control plane lets such mail through only with `ENVIRONMENT_OWN_MAIL` set to `on` (#3530 step 6).
