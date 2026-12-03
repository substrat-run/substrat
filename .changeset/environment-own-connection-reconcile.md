---
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

A named environment's scope can be reconciled as soon as its own connection is stored, so a hosted scope seals to its own Scrive account's key without a `substrat scope provision` (`reconcileEnvironmentOwnScope`; the relay's `onUpserted` now names the owning scope). The control plane runs it behind `ENVIRONMENT_OWN_CONNECTION_RECONCILE`, off by default.
