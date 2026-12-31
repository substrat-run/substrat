---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/control-plane-api': minor
---

A tenant's own egress policy per app: `HostAdmin.setEgressPolicy` and `egressPolicyOf`, audited and stored on the tenant's row, `GET` and `PUT /tenants/:tenantId/verticals/:slug/egress-policy`, and the policy on the directory's answer about a gated caller. Deleting an app removes every tenant's policy for it. A rebind onto another app takes the policy along, or is refused where it cannot. It narrows the hosts an app declares, and holds only calls that leave through the egress gate.
