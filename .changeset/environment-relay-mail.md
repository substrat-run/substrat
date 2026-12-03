---
'@substrat-run/control-plane': patch
---

The email relay sends a named environment's mail through a mail connection its own scope owns, on a call proven to come from that scope, never through the tenant's and never as the platform. Off by default, under the same `ENVIRONMENT_OWN_MAIL` switch as its queued mail (#3530 step 6).
