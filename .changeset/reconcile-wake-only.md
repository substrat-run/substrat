---
"@substrat-run/kernel": minor
"@substrat-run/control-plane-api": minor
---

The platform sweep's provision-reconcile phase can leave one app's installs to their own on-wake asks (`provisionReconcileWakeOnly`, reported as `leftToWake`). It is off by default. Installs with no receipt yet and installs behind only on their follow-up stay in the phase. `reconcileWakeOnlyOf` reads the control plane's `PROVISION_RECONCILE_WAKE_ONLY`, and ignores it while the wake handler is switched off.
