---
'@substrat-run/control-plane-api': minor
---

Support grants over HTTP (D-92 Q3): a tenant gives, lists and revokes them at `/tenants/:tenantId/support-grants`, and an app's developer reads a trace under one at `GET /observability/support-trace`, narrowed to the app's own hops and recorded in the tenant's admin log.
