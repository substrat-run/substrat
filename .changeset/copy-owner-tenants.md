---
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

A probe for the tenant copy alarm (#3540): `SCOPE_COPY_OWNER_TENANTS` names the tenants whose copy cleanup runs from their own alarm while `SCOPE_COPY_OWNER` is unset, and the scheduled pass keeps sweeping every tenant as their fallback. For those tenants, each copy handoff their object acknowledges and each copy the alarm or the pass looks at leaves a receipt, kept as evidence where `TENANT_DUE_INDEX` is bound; a run that looks at no copy leaves none, and a receipt that fails to record never fails the work, so a missing receipt does not prove the work did not run. adapter-cloudflare: `scopeCopyOwnedByTenant` and `scopeCopyOwnerTenants`; `defineTenantDueWorkDO`'s `owned` is also given the tenant, and it takes an optional `onEnsured` receipt hook. control-plane-api: `sweepScopeScriptCopies` takes an optional `onCopy` observer. Unset, nothing changes.
