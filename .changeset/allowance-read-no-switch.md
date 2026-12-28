---
'@substrat-run/control-plane-api': minor
---

A team's month against its free allowance (`GET /tenants/:tenantId/billing/allowance`) is read without a switch: the `billingAllowance` option is gone. A plane that keeps no cost rollup or markup schedule still answers 501.
