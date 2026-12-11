---
"@substrat-run/contracts": minor
"@substrat-run/kernel": minor
"@substrat-run/adapter-sqlite": minor
"@substrat-run/adapter-cloudflare": minor
"@substrat-run/contract-tests": patch
"@substrat-run/control-plane-api": minor
"@substrat-run/control-plane": patch
"@substrat-run/dashboard": patch
---

D-88's serving ceiling, off unless `BILLING_SERVING_CEILING=on`: when a team with no card on file writes usage, its month is checked against the ceiling (`BILLING_SERVING_CEILING_USD`, default 50), at most once per 15 minutes. Past 80% a warning notice is recorded once a month, and at the ceiling every tenant its payer pays for is held until the month turns and a stop notice is recorded; each notice goes to the control plane's `servingNotify` option, which the control plane wires to the dashboard's new `BillingNotices` entrypoint (a service binding, `BILLING_NOTICES`). The dashboard mails the team's active owners from its own roster, so no owner address enters the control plane; without the binding a notice is recorded and logged as unsent. A card, a staff clear (`POST /tenants/:tenantId/billing/serving-hold/clear`) or the month's turn ends the hold. Billing shows the ceiling and the hold, and the cost rollup takes an `onRecorded` hook.
