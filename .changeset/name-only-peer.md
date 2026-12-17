---
"@substrat-run/contracts": minor
"@substrat-run/model-emit": patch
---

A module's `peers` may name an app by name only: no operation and no key (`{ operations: [], permissions: [] }`), which grants nothing and keeps a caller pushed pinned to its tenant read under the declared name, so its contract bindings and an operator's switch-off still apply. `PERMISSIONS.md` shows such a row as "none (name only)", holding nothing.
