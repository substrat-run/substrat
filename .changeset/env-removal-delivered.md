---
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-auth': minor
---

A removed setting is now removed from the running app too. `/internal/configure` takes `remove`, a list of app setting names, and answers the ones it removed through the new `onUnconfigure` hook (the worker door wires it to the identity directory's new `removeScopeConfig`); a `substrat:` entry is never removed this way. The control plane's configure route passes `remove` on and answers `removed`, only what the app confirmed, and `TenantPlane.unconfigureInstance` is the dashboard's call. Removing a named environment's own setting removes it from the environment's running app as well, and its answer says `removedFromApp`.
