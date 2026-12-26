---
'@substrat-run/control-plane-api': patch
---

Rolling a scope back out of a facet is no longer refused for an app taken out of `SCOPE_FACET_MOVE_APPS`; a rollback of a scope no facet serves answers 409 `not-moved` or `move-registered` without asking it.
