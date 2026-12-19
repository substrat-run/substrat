---
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane-client': minor
'@substrat-run/cli': minor
'@substrat-run/kernel': patch
'@substrat-run/contract-tests': patch
'@substrat-run/console': patch
---

`substrat scope status` and the console's scope page say how many of the running version's migrations a scope has recorded, and which are missing, or why that is unknown. The platform sweep no longer reports migration figures from a control plane that runs no modules, where every scope read as migrated.
