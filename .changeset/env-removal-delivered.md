---
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/vertical-auth': minor
---

A removed setting is now removed from the running app too. `/internal/configure` takes `remove`, a list of app setting names, and answers the ones it removed through the new `onUnconfigure` hook (the worker door wires it to the identity directory's new `removeScopeConfig`); a `substrat:` entry is never removed this way. The control plane's configure route passes `remove` on and answers `removed`, only what the app confirmed, and `TenantPlane.unconfigureInstance` is the dashboard's call. Removing a named environment's own setting takes it off the environment's running app as well: a key it carries from production gets production's value (`fromProduction`), any other key is removed, and the answer says `removedFromApp`. A repeated removal asks the app again; a serve or a save reads the settings again after its delivery and takes off one removed meanwhile, and a removal hands back a value set meanwhile.
