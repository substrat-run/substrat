---
'@substrat-run/contracts': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane-client': minor
'@substrat-run/cli': minor
'@substrat-run/console': patch
'@substrat-run/dashboard': patch
'@substrat-run/control-plane': patch
---

Staff can mark a team not billable (D-88, proposed amendment). The platform-granted `not-billable` entitlement carries a reason, who set it and an optional end. The staff routes `/tenants/:tenantId/billing/not-billable` set and end it, and so does `substrat billing not-billable`. Every place that judges a payer asks `readPayerStanding`. The console shows the mark on the tenant page, the tenant list and Meters, and the dashboard's Billing tab says the team is not billed.
