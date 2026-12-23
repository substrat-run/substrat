---
'@substrat-run/control-plane': patch
'@substrat-run/control-plane-api': patch
---

A named environment given connections of its own now sends its own mail through its own mail connection, and its scope is reconciled as soon as its own connection is stored, with no switch: `ENVIRONMENT_OWN_MAIL` and `ENVIRONMENT_OWN_CONNECTION_RECONCILE` are gone.
