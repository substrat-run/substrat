---
'@substrat-run/control-plane-api': minor
---

A team's month against its free allowance (`GET /tenants/:tenantId/billing/allowance`) is read without a switch: the `billingAllowance` option is gone. A plane that keeps no cost rollup or markup schedule still answers 501. A control plane that did not set `BILLING_ALLOWANCE` answers the read from this release on, and Billing shows each team its month against the free allowance. It is a read and a display: nothing is paused, refused or charged by it.
