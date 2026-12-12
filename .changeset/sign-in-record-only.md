---
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': patch
---

Every delivery of `substrat:auth` records the sign-in it delivered: there is no setting for it any more. `createControlPlaneApi`, `ManagedTenantDeps` and `StudioInstallDeps` lose the optional `recordSignIns`; a host that implements no `recordScopeSignIn` records nothing, as before (K-67, #3567).
