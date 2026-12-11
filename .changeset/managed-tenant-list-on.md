---
"@substrat-run/control-plane": patch
"@substrat-run/control-plane-api": patch
---

D-80: a manager can list the tenants it provisioned (`GET /tenants/:tenantId/managed-tenants`) on the hosted platform. The control plane no longer reads `MANAGED_TENANT_LIST`; `managedTenantList` stays an option for a control plane run elsewhere.
