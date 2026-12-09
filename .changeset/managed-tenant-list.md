---
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
---

A manager can list the tenants it provisioned (`GET /tenants/:tenantId/managed-tenants`), behind the `managedTenantList` option (off by default; `MANAGED_TENANT_LIST=on` in the control plane). `HostAdmin.listTenants` takes a `provisionedByTenant` filter.
