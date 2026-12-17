---
'@substrat-run/kernel': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/contract-tests': patch
'@substrat-run/contracts': patch
'@substrat-run/cli': patch
---

An entitlement grant or revoke now reaches a tenant's existing installs: a revoked key was honoured until something else reconciled them (#4795).

`provisionReconcileTarget` and `reconcileProgressOf` take the tenant's list, and `HostAdmin` gains `fleetEntitlements`.
