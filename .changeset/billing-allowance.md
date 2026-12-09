---
"@substrat-run/contracts": minor
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/dashboard": patch
"@substrat-run/docs": patch
---

A team's free allowance (D-88): Billing shows this month's usage at the platform's price against 5 USD free, with what is left or over. The control plane answers it at `GET /tenants/:tenantId/billing/allowance`, behind `BILLING_ALLOWANCE=on`. Nothing is charged yet.
