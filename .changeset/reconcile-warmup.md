---
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

A promote can warm the installs in use before a person's first request has to (K-69). `reconcileWarmupPlan` lists a vertical's installs whose provision receipt is behind the version they run, leaving out the ones the stale-scopes report calls idle, and `reconcileWarmupEnabled` reads the `PROVISION_RECONCILE_WARMUP` setting. The control-plane API takes a `startReconcileWarmup` option, called after a promote serves a version on prod. The control plane runs the warm-up in an object per app, which wakes each listed install through its own drain, a batch at a time from its alarm. It is off until `PROVISION_RECONCILE_WARMUP` is `on`.
